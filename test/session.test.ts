import "./setup.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { getChat, listChats } from "../src/core/chats.ts";
import { Session, type SessionOptions } from "../src/core/session.ts";
import { loadSettings, saveSettings, updateProject } from "../src/core/settings.ts";
import type { Answer, Ask, Item, ToolItem } from "../src/shared/types.ts";
import { type Body, type Reply, startFakeApi } from "./fake-api.ts";
import { tempFolder } from "./setup.ts";

let script: (body: Body, step: number) => Reply;
let main: Body[] = [];
const isHelper = (body: Body) => body.model.includes("haiku");
const api = await startFakeApi((body) => {
  if (isHelper(body)) return { text: "Fix the greeting\n\nThe user asked for a fix in hello.txt. It is done." };
  main.push(structuredClone(body));
  return script(body, main.length - 1);
});
process.env.ANTHROPIC_BASE_URL = api.url;
after(() => api.close());

let cwd = "";
let answerWith: (ask: Ask) => Answer = () => ({ choices: ["yes"] });
beforeEach(() => {
  cwd = tempFolder("project");
  main = [];
  answerWith = () => ({ choices: ["yes"] });
  saveSettings({ compactAt: 200_000, memory: true });
});

function open(options: Partial<SessionOptions> = {}) {
  const session = new Session({ cwd, ...options });
  const asks: Ask[] = [];
  session.subscribe((event) => {
    if (event.type !== "state") return;
    const [ask] = event.state.asks;
    if (!ask || asks.some(({ id }) => id === ask.id)) return;
    asks.push(ask);
    queueMicrotask(() => session.answer(ask.id, answerWith(ask)));
  });
  return { session, asks };
}

const idle = (session: Session) =>
  new Promise<void>((resolve) => {
    const stop = session.subscribe((event) => {
      if (event.type !== "state" || event.state.busy) return;
      stop();
      resolve();
    });
  });

async function say(session: Session, text: string) {
  const done = idle(session);
  session.send(text);
  await done;
}

const tools = (session: Session) => session.items.filter((item): item is ToolItem => item.type === "tool");
const texts = (items: Item[], type: Item["type"]) => items.flatMap((item) => (item.type === type && "text" in item ? [item.text] : []));
const results = (body: Body) => body.messages.at(-1)!.content.filter((block: any) => block.type === "tool_result");

/** Every tool call must be answered in the next message, and roles must follow the API's rules. */
function assertValid({ messages }: Body) {
  assert.equal(messages[0]!.role, "user");
  messages.forEach(({ role, content }, index) => {
    const next = messages[index + 1];
    if (role === "system") {
      assert.equal(messages[index - 1]!.role, "user");
      assert.ok(!next || next.role === "assistant");
    }
    const calls = Array.isArray(content) ? content.filter((block: any) => block.type === "tool_use").map((block: any) => block.id) : [];
    if (calls.length) assert.deepEqual(next!.content.filter((block: any) => block.type === "tool_result").map((block: any) => block.tool_use_id), calls);
  });
}

test("reads, edits, asks first, and undoes", async () => {
  const file = join(cwd, "hello.txt");
  writeFileSync(file, "hello wrld\n");
  script = (_, step) =>
    [
      { thinking: "Look first", tools: [{ name: "read", input: { path: "hello.txt" } }] },
      { tools: [{ name: "edit", input: { path: "hello.txt", old: "wrld", new: "world" } }] },
      { text: "Fixed the typo." },
    ][step]!;
  const { session, asks } = open();
  await say(session, "Fix the typo");
  assert.equal(readFileSync(file, "utf8"), "hello world\n");
  assert.equal(asks.length, 1);
  assert.equal(asks[0]!.diff?.added, 1);
  assert.deepEqual(texts(session.items, "text"), ["Fixed the typo."]);
  assert.equal(session.checkpoints.changes()[0]!.path, "hello.txt");
  main.forEach(assertValid);
  assert.match(session.undo(), /Restored hello.txt/);
  assert.equal(readFileSync(file, "utf8"), "hello wrld\n");
  session.close();
});

test("history only grows, and the system prompt and tools never change within a chat", async () => {
  script = () => ({ thinking: "ok", text: "Done." });
  const { session } = open();
  await say(session, "one");
  session.setModel({ persona: "reviewer" });
  session.setMode("plan");
  await say(session, "two");
  await say(session, "three");
  for (let index = 1; index < main.length; index++) {
    const before = main[index - 1]!;
    const now = main[index]!;
    assert.deepEqual(now.system, before.system);
    assert.deepEqual(now.tools, before.tools);
    assert.deepEqual(now.messages.slice(0, before.messages.length), before.messages);
    assertValid(now);
  }
  const note = main[1]!.messages.at(-1)!;
  assert.equal(note.role, "system");
  assert.match(note.content, /Reviewer/);
  assert.match(note.content, /Plan mode is on/);
  assert.equal(main[2]!.messages.at(-1)!.role, "user");
  session.close();
});

test("a declined command does not run, and its reason reaches the agent", async () => {
  answerWith = () => ({ choices: ["no"], text: "use pnpm" });
  script = (_, step) => (step ? { text: "Understood." } : { tools: [{ name: "bash", input: { command: "touch ran" } }] });
  const { session } = open();
  await say(session, "Install");
  assert.ok(!existsSync(join(cwd, "ran")));
  assert.match(results(main[1]!)[0].content, /use pnpm/);
  session.close();
});

test("always allow is remembered for the project and only covers that command", async () => {
  answerWith = () => ({ choices: ["always"] });
  script = (_, step) =>
    step === 0 ? { tools: ["git add a", "git add b", "git add b; touch sneaky"].map((command) => ({ name: "bash", input: { command } })) } : { text: "ok" };
  const { session, asks } = open();
  await say(session, "go");
  assert.equal(asks.length, 2);
  assert.ok(loadSettings().projects[cwd]!.allow.includes("bash(git add *)"));
  session.close();
});

test("plan mode blocks changes until the plan is approved", async () => {
  answerWith = (ask) => ({ choices: [ask.kind === "plan" ? "edit" : "yes"] });
  script = (_, step) =>
    [
      { tools: [{ name: "write", input: { path: "a.txt", content: "early" } }] },
      { tools: [{ name: "propose_plan", input: { plan: "Write a.txt" } }] },
      { tools: [{ name: "write", input: { path: "a.txt", content: "late" } }] },
      { text: "Done." },
    ][step]!;
  const { session } = open({ overrides: { mode: "plan" } });
  await say(session, "go");
  assert.equal(tools(session)[0]!.status, "failed");
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "late");
  assert.equal(session.state.mode, "edit");
  session.close();
});

test("stopping mid-reply and mid-command leaves a history the API accepts", async () => {
  script = (_, step) => [{ text: "A long reply that keeps going and going", pace: 120 }, { tools: [{ name: "bash", input: { command: "sleep 30" } }] }, { text: "Back." }][step]!;
  const { session } = open({ overrides: { mode: "auto" } });
  for (const [index, delay] of [200, 500].entries()) {
    const done = idle(session);
    session.send(`message ${index}`);
    setTimeout(() => session.interrupt(), delay);
    await done;
  }
  await say(session, "again");
  main.forEach(assertValid);
  assert.match(JSON.stringify(main[1]!.messages), /The user stopped this reply/);
  assert.equal(texts(session.items, "text").at(-1), "Back.");
  session.close();
});

test("messages sent during a turn reach the agent with the next tool results", async () => {
  script = (_, step) => (step ? { text: "ok" } : { tools: [{ name: "bash", input: { command: "sleep 0.4" } }] });
  const { session } = open({ overrides: { mode: "auto" } });
  const done = idle(session);
  session.send("start");
  setTimeout(() => session.send("also do this"), 200);
  await done;
  assert.equal(main.length, 2);
  assert.match(main[1]!.messages.at(-1)!.content.at(-1).text, /also do this/);
  session.close();
});

test("a dropped connection is retried without repeating text", async () => {
  script = (_, step) => (step ? { text: "Whole answer." } : { text: "Half an ans", drop: true });
  const { session } = open();
  await say(session, "go");
  assert.deepEqual(texts(session.items, "text"), ["Whole answer."]);
  session.close();
});

test("an API error is shown and the chat can continue", async () => {
  script = (_, step) => (step ? { text: "Working again." } : { status: 401 });
  const { session } = open();
  await say(session, "go");
  assert.match(texts(session.items, "notice")[0]!, /API key was rejected/);
  await say(session, "again");
  assertValid(main[1]!);
  session.close();
});

test("a call cut off at the length limit does not run", async () => {
  script = (_, step) => (step ? { text: "ok" } : { tools: [{ name: "write", input: { path: "x", content: "partial" } }], stop: "max_tokens" });
  const { session } = open({ overrides: { mode: "auto" } });
  await say(session, "go");
  assert.ok(!existsSync(join(cwd, "x")));
  assert.match(results(main[1]!)[0].content, /did not run/);
  session.close();
});

test("a full chat is condensed and work continues", async () => {
  saveSettings({ compactAt: 20_000 });
  script = (body) => ({ text: JSON.stringify(body.messages.at(-1)).includes("handoff note so this work") ? "NOTE: the user likes tea." : "Reply." });
  const { session } = open();
  await say(session, "first");
  session.state = { ...session.state, usage: { ...session.state.usage, context: 30_000 } };
  await say(session, "second");
  assert.equal(main.length, 3);
  assert.equal(main[2]!.messages.length, 2);
  assert.match(main[2]!.messages[0]!.content, /likes tea/);
  assert.equal(texts(session.items, "user").length, 2);
  session.close();
});

test("a chat resumes with its transcript, history and undo", async () => {
  script = (_, step) => (step ? { text: "ok" } : { tools: [{ name: "write", input: { path: "new.txt", content: "hi" } }] });
  const { session } = open();
  await say(session, "make a file");
  session.close();
  const { session: again } = open({ resume: session.id });
  assert.deepEqual(again.items, session.items);
  await say(again, "more");
  assertValid(main.at(-1)!);
  assert.deepEqual(main.at(-1)!.messages.slice(0, 3), main[1]!.messages);
  assert.match(again.undo(), /Restored new.txt/);
  assert.ok(!existsSync(join(cwd, "new.txt")));
  again.close();
});

test("a finished chat gets a title and summary, and the next chat receives them", async () => {
  script = () => ({ text: "ok" });
  const { session } = open();
  await say(session, "hello");
  while (!getChat(cwd, session.id)?.summarized) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(listChats(cwd)[0]!.title, "Fix the greeting");
  session.close();
  const { session: next } = open();
  await say(next, "hi");
  assert.match(main.at(-1)!.system[1].text, /# Past chats in this project[\s\S]*hello\.txt/);
  next.close();
});

test("helper agents run apart, nest under their call and cannot start more agents", async () => {
  script = (body, step) => {
    const helper = body.system[0].text.startsWith("You are a helper agent");
    if (helper) return { text: `Report on ${body.messages[0]!.content}` };
    return step ? { text: "All done." } : { tools: ["one", "two"].map((prompt) => ({ name: "task", input: { title: prompt, prompt } })) };
  };
  const { session } = open();
  await say(session, "look around");
  const last = main.at(-1)!;
  assert.deepEqual(results(last).map((block: any) => block.content), ["Report on one", "Report on two"]);
  assert.equal(tools(session)[0]!.children!.length, 1);
  const helper = main.find((body) => body.system[0].text.startsWith("You are a helper"))!;
  assert.deepEqual(helper.tools!.map(({ name }) => name).slice(0, 3), ["read", "find", "search"]);
  assert.ok(!helper.tools!.some(({ name }) => name === "task" || name === "edit"));
  session.close();
});

test("hooks can block a tool, and project hooks wait for trust", async () => {
  const folder = join(cwd, ".moth");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(folder);
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ hooks: { beforeTool: [{ match: "bash", run: "echo not today >&2; exit 2" }] } }));
  script = (body) => (body.messages.at(-1)!.role === "user" && results(body).length ? { text: "ok" } : { tools: [{ name: "bash", input: { command: "touch ran" } }] });
  const first = open({ overrides: { mode: "auto" } }).session;
  await say(first, "go");
  assert.ok(existsSync(join(cwd, "ran")));
  assert.match(texts(first.items, "notice")[0]!, /\/trust/);
  first.close();
  updateProject(cwd, { trusted: true });
  const second = open({ overrides: { mode: "auto" } }).session;
  await say(second, "go");
  assert.match(tools(second)[0]!.text, /not today/);
  second.close();
});
