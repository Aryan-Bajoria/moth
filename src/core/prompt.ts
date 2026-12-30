import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { platform, release } from "node:os";
import { execFileSync } from "node:child_process";
import type { Persona, SkillInfo } from "../shared/types.ts";
import { digestSource } from "./chats.ts";
import { type Document, formatDocument, loadDocuments } from "./documents.ts";
import { readText, writeText } from "./files.ts";
import { memorySource } from "./memory.ts";
import { assets, inHome } from "./paths.ts";
import type { Settings } from "./settings.ts";
import { readSummary } from "./summary.ts";

const promptFile = inHome("system-prompt.md");
const defaultPrompt = () => readText(join(assets, "system-prompt.md"))!.trim();

export const getPrompt = () => {
  const custom = readText(promptFile)?.trim();
  return { text: custom || defaultPrompt(), custom: Boolean(custom) };
};

export function savePrompt(text: string) {
  if (!text.trim() || text.trim() === defaultPrompt()) rmSync(promptFile, { force: true });
  else writeText(promptFile, `${text.trim()}\n`);
}

/** Later folders win, so a user or project file replaces a preset with the same name. */
function layered<T extends string>(folders: [T, string][]): (Document & { source: T })[] {
  const byId = new Map<string, Document & { source: T }>();
  for (const [source, folder] of folders) {
    for (const document of loadDocuments(folder)) byId.set(document.id, { ...document, source });
  }
  return [...byId.values()];
}

export const listPersonas = (): Persona[] =>
  layered([
    ["preset", join(assets, "personas")],
    ["user", inHome("personas")],
  ]).map(({ id, meta, body, source }) => ({
    id,
    name: meta.name ?? id,
    description: meta.description ?? "",
    body,
    builtIn: source === "preset",
  }));

const safeId = (name: string) => {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!id) throw new Error("Use at least one letter or number in the name.");
  return id;
};

export function savePersona({ id, name, description, body }: Pick<Persona, "name" | "description" | "body"> & { id?: string }) {
  const file = safeId(id || name);
  writeText(inHome("personas", `${file}.md`), formatDocument({ name, description }, body));
  return file;
}

/** Deletes a custom persona. A preset that was edited goes back to its original text. */
export const removePersona = (id: string) => rmSync(inHome("personas", `${safeId(id)}.md`), { force: true });

export const listSkills = (cwd: string) =>
  layered([
    ["preset", join(assets, "skills")],
    ["user", inHome("skills")],
    ["project", join(cwd, ".moth", "skills")],
  ]);

export const skillInfo = (cwd: string): SkillInfo[] =>
  listSkills(cwd).map(({ id, meta, source }) => ({ name: id, description: meta.description ?? "", source }));

export function skillPrompt(cwd: string, name: string, args = ""): string | undefined {
  const skill = listSkills(cwd).find(({ id }) => id === name);
  if (!skill) return undefined;
  const request = args ? `\n\nRequest: ${args}` : "";
  return `<skill name="${name}" file="${skill.path}">\n${skill.body}\n</skill>${request}`;
}

export const listAgents = (cwd: string) =>
  layered([
    ["user", inHome("agents")],
    ["project", join(cwd, ".moth", "agents")],
  ]);

const instructionFiles = ["AGENTS.md", "CLAUDE.md"];
const projectInstructions = (cwd: string) =>
  instructionFiles.map((name) => ({ name, text: readText(join(cwd, name)) })).find(({ text }) => text?.trim());

const branch = (cwd: string) => {
  try {
    return execFileSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "detached";
  } catch {
    return undefined;
  }
};

const section = (title: string, body: string | undefined) => (body?.trim() ? `# ${title}\n\n${body.trim()}` : "");
const join2 = (parts: string[]) => parts.filter(Boolean).join("\n\n");
const bullets = (documents: Document[]) => documents.map(({ id, meta }) => `- ${id}: ${meta.description ?? ""}`).join("\n");

/**
 * Two parts: the first is the same for every chat in a project setup and caches well,
 * the second holds what is specific to this chat. Both stay fixed for the chat's lifetime.
 */
export function buildSystem(cwd: string, sessionId: string, settings: Settings): [string, string] {
  const persona = listPersonas().find(({ id }) => id === settings.persona);
  const instructions = projectInstructions(cwd);
  const git = branch(cwd);
  const summaries = settings.memory
    ? [
        section("What you know about the user and project", readSummary(memorySource(cwd)).text),
        section("Past chats in this project", readSummary(digestSource(cwd, sessionId)).text),
      ]
    : [];
  return [
    join2([
      getPrompt().text,
      section(`Persona: ${persona?.name}`, persona?.body),
      section("Skills", bullets(listSkills(cwd))),
      section("Agents for the task tool", bullets(listAgents(cwd))),
    ]),
    join2([
      section(
        "Environment",
        [
          `Project folder: ${cwd}`,
          `Project name: ${basename(cwd)}`,
          `System: ${platform()} ${release()}`,
          `Date: ${new Date().toLocaleDateString("en-CA")}`,
          git ? `Git branch at the start of the chat: ${git}` : "Not a git repository",
        ].join("\n"),
      ),
      section(`Project instructions from ${instructions?.name}`, instructions?.text),
      ...summaries,
      summaries.some(Boolean)
        ? "The two summaries above are condensed and may be out of date. Use the memory tool to search the full entries, and trust the code over a summary."
        : "",
    ]),
  ];
}
