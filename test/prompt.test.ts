import { tempFolder } from "./setup.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { updateChat } from "../src/core/chats.ts";
import { parseDocument } from "../src/core/documents.ts";
import { writeJson } from "../src/core/files.ts";
import { addMemory, listMemories, memorySource, removeMemory } from "../src/core/memory.ts";
import { buildSystem, getPrompt, listPersonas, listSkills, removePersona, savePersona, savePrompt, skillPrompt } from "../src/core/prompt.ts";
import { loadSettings } from "../src/core/settings.ts";
import { readSummary } from "../src/core/summary.ts";
import { builtInTools } from "../src/core/tools/index.ts";

const build = (cwd: string, change = {}) => buildSystem(cwd, "now", { ...loadSettings(), ...change });

test("the prompt names only tools that exist, and stays short", () => {
  const { text } = getPrompt();
  const names = new Set(builtInTools.map(({ name }) => name));
  for (const [, name] of text.matchAll(/\bthe (\w+) tool\b/g)) assert.ok(names.has(name!), name);
  assert.ok(text.split(/\s+/).length < 1100);
});

test("the persona picks what is added, and the base prompt stays the same", () => {
  const cwd = tempFolder("project");
  for (const { id, name, body } of listPersonas()) {
    const [stable] = build(cwd, { persona: id });
    assert.ok(stable.startsWith(getPrompt().text));
    assert.ok(stable.includes(`# Persona: ${name}\n\n${body}`));
  }
});

test("a user can edit the prompt and personas, and get the originals back", () => {
  const cwd = tempFolder("project");
  const original = getPrompt().text;
  savePrompt("Only answer in haiku.");
  assert.ok(build(cwd)[0].startsWith("Only answer in haiku."));
  savePrompt("");
  assert.deepEqual(getPrompt(), { text: original, custom: false });
  savePersona({ id: "teacher", name: "Teacher", description: "Mine", body: "Short lessons." });
  assert.equal(listPersonas().find(({ id }) => id === "teacher")!.body, "Short lessons.");
  removePersona("teacher");
  assert.match(listPersonas().find(({ id }) => id === "teacher")!.body, /practising/);
  assert.equal(savePersona({ name: "../../Evil Name", description: "", body: "x" }), "evil-name");
  removePersona("evil-name");
});

test("the agent gets the memory summary and not the full memories", () => {
  const cwd = tempFolder("project");
  for (let index = 0; index < 40; index++) addMemory(`Fact number ${index} about ${"something ".repeat(10)}`, cwd, "user");
  const source = memorySource(cwd);
  assert.ok(readSummary(source).text.length <= 1600);
  assert.equal(readSummary(source).written, false);
});

test("a deleted memory leaves the prompt at once, even when an old summary holds it", async () => {
  const cwd = tempFolder("project");
  const secret = addMemory("The user likes durian", cwd, "user");
  addMemory("The project uses pnpm", cwd, "user");
  const source = memorySource(cwd);
  const { createHash } = await import("node:crypto");
  writeJson(source.file, { hash: createHash("sha256").update(source.entries.join("\n")).digest("hex"), text: "Likes durian. Uses pnpm." });
  assert.match(build(cwd)[1], /Likes durian\. Uses pnpm\./);
  removeMemory(secret.id);
  assert.doesNotMatch(build(cwd)[1], /durian/);
  assert.match(build(cwd)[1], /pnpm/);
  assert.doesNotMatch(build(cwd, { memory: false })[1], /pnpm/);
});

test("memories stay in their project and refuse credentials", () => {
  const [one, two] = [tempFolder("project"), tempFolder("project")];
  addMemory("Only here", one, "agent");
  addMemory("Everywhere", "all", "agent");
  assert.deepEqual(listMemories(two).map(({ text }) => text), ["Everywhere"]);
  for (const text of [`key is sk-ant-${"a".repeat(24)}`, "password: hunter2hunter2", "  "]) assert.throws(() => addMemory(text, one, "agent"));
});

test("past chats reach the prompt, without the open chat", () => {
  const cwd = tempFolder("project");
  updateChat(cwd, "old", { title: "Add login", summary: "Added a login form in auth.ts.", turns: 2, summarized: 2 });
  updateChat(cwd, "now", { title: "Current", summary: "Doing things.", turns: 1, summarized: 1 });
  const [, context] = build(cwd);
  assert.match(context, /Add login: Added a login form/);
  assert.doesNotMatch(context, /Doing things/);
});

test("project instructions, skills and overrides are found", () => {
  const cwd = tempFolder("project");
  writeFileSync(join(cwd, "AGENTS.md"), "Use tabs.");
  mkdirSync(join(cwd, ".moth", "skills", "review"), { recursive: true });
  writeFileSync(join(cwd, ".moth", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Ours\n---\nOur way.");
  const [stable, context] = build(cwd);
  assert.match(context, /# Project instructions from AGENTS\.md\n\nUse tabs\./);
  assert.match(stable, /- review: Ours/);
  assert.match(skillPrompt(cwd, "review", "the parser")!, /Our way\.[\s\S]*Request: the parser/);
  assert.ok(listSkills(cwd).every(({ meta }) => meta.description));
});

test("front matter with folded text and colons", () => {
  const { meta, body } = parseDocument('---\nname: "a"\ndescription: >-\n  One two\n  three: four\nhooks:\n  Stop: x\n---\n\nBody');
  assert.equal(meta.name, "a");
  assert.equal(meta.description, "One two three: four");
  assert.equal(body, "Body");
});
