import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandInfo, CommandResult, Mode, Option } from "../shared/types.ts";
import { ago, modeLabels, money, percent, tokens } from "../shared/format.ts";
import { listChats } from "./chats.ts";
import { addMemory, listMemories, memorySource } from "./memory.ts";
import { availableModels } from "./catalog.ts";
import { efforts, modelName } from "./models.ts";
import { findModel, isUsable, saveKey } from "./providers.ts";
import { listPersonas, skillInfo, skillPrompt } from "./prompt.ts";
import type { Session } from "./session.ts";
import { loadSettings, saveSettings, updateProject } from "./settings.ts";
import { readSummary } from "./summary.ts";

interface Command extends CommandInfo {
  run(session: Session, args: string): CommandResult | Promise<CommandResult>;
}

interface Setting {
  name: string;
  description: string;
  title: string;
  options(session: Session): (Omit<Option, "command"> & { value: string })[];
  /** Applies the value and returns a confirmation. */
  set(session: Session, value: string): string;
}

/** A command that sets one value, and offers a menu when it is called without one. */
const choice = ({ name, description, title, options, set }: Setting): Command => ({
  name,
  description,
  args: "[name]",
  run(session, args) {
    if (args) return { text: set(session, args) };
    return { pick: { title, options: options(session).map(({ value, ...option }) => ({ ...option, command: `/${name} ${value}` })) } };
  },
});

const oneOf = <T extends string>(values: readonly T[], value: string): T => {
  const found = values.find((candidate) => candidate === value.toLowerCase());
  if (!found) throw new Error(`Choose one of: ${values.join(", ")}.`);
  return found;
};

const modes = Object.keys(modeLabels) as Mode[];

function exportChat(session: Session): string {
  const path = join(session.cwd, `moth-${session.id.slice(0, 8)}.md`);
  const body = session.items.flatMap((item) => {
    if (item.type === "user") return [`## You\n\n${item.text}`];
    if (item.type === "text") return [item.text];
    if (item.type === "tool") return [`> ${item.title}`];
    return [];
  });
  writeFileSync(path, `# ${session.state.title}\n\n${body.join("\n\n")}\n`);
  return path;
}

async function chooseModel(session: Session, wanted: string): Promise<CommandResult> {
  const use = (model: string) => {
    session.setModel({ model });
    saveSettings({ model });
    return { text: `Now using ${modelName(model)}.` };
  };
  const { models, problems } = await availableModels();
  if (models.some(({ id }) => id === wanted)) return use(wanted);
  const words = wanted.toLowerCase().split(/\s+/);
  const matches = models.filter(({ id, name }) => words.every((word) => `${id} ${name}`.toLowerCase().includes(word)));
  if (wanted && matches.length === 1) return use(matches[0]!.id);
  const text = problems.join(" ") || undefined;
  if (matches.length) {
    const options = matches.map(({ id, name, hint }) => ({ label: name, hint, command: `/model ${id}`, current: id === session.state.model }));
    return { text, pick: { title: matches.length > 12 ? "Model. Narrow this list with /model and part of a name" : "Model", options } };
  }
  // Accepts a full id that the provider does not list.
  if (/^claude-|\//.test(wanted) && findModel(wanted).provider) return use(wanted);
  return { text: text ?? (models.length ? `No model matches "${wanted}".` : "Add an API key first with /key.") };
}

const commands: Command[] = [
  { name: "new", description: "Start a new chat", run: () => ({ open: "new" }) },
  {
    name: "resume",
    description: "Open an earlier chat",
    run({ cwd, id }) {
      const options = listChats(cwd).map((chat) => ({ label: chat.title, hint: ago(chat.updated), command: `/open ${chat.id}`, current: chat.id === id }));
      return options.length ? { pick: { title: "Open a chat", options } } : { text: "There are no earlier chats in this project." };
    },
  },
  { name: "model", description: "Choose the model, or search by name", args: "[name]", run: chooseModel },
  choice({
    name: "effort",
    description: "Choose how much the model thinks",
    title: "Effort",
    options: ({ state }) => efforts.map((value) => ({ value, label: value, current: value === state.effort })),
    set(session, value) {
      const effort = oneOf(efforts, value);
      session.setModel({ effort });
      saveSettings({ effort });
      return `Effort is now ${effort}.`;
    },
  }),
  choice({
    name: "mode",
    description: "Choose what needs your approval",
    title: "Approval",
    options: ({ state }) => modes.map((value) => ({ value, ...modeLabels[value], current: value === state.mode })),
    set(session, value) {
      const mode = oneOf(modes, value);
      session.setMode(mode);
      return `${modeLabels[mode].label}. ${modeLabels[mode].hint}.`;
    },
  }),
  choice({
    name: "persona",
    description: "Choose a persona for the system prompt",
    title: "Persona",
    options: ({ state }) => listPersonas().map(({ id, name, description }) => ({ value: id, label: name, hint: description, current: id === state.persona })),
    set(session, value) {
      const personas = listPersonas();
      const persona = oneOf(personas.map(({ id }) => id), value);
      session.setModel({ persona });
      saveSettings({ persona });
      return `Persona is now ${personas.find(({ id }) => id === persona)!.name}.`;
    },
  }),
  {
    name: "memory",
    description: "See saved memories and the summary the agent gets",
    run({ cwd }) {
      const memories = listMemories(cwd);
      if (!memories.length) return { view: "memory", text: "Nothing is saved yet. Add one with /remember." };
      const summary = readSummary(memorySource(cwd));
      const list = memories.map(({ id, text, scope }) => `- \`${id}\` ${text}${scope === "all" ? " (all projects)" : ""}`).join("\n");
      return {
        view: "memory",
        text: `**Saved memories**\n${list}\n\n**${summary.written ? "Summary the agent gets" : "Shortened list the agent gets until a summary is written"}**\n\n${summary.text}`,
      };
    },
  },
  {
    name: "remember",
    description: "Save a memory for this project",
    args: "<text>",
    run: ({ cwd }, args) => ({ text: `Saved: ${addMemory(args, cwd, "user").text}` }),
  },
  { name: "prompt", description: "See or edit the system prompt", run: () => ({ view: "prompt" }) },
  {
    name: "skills",
    description: "List skills",
    run: ({ cwd }) => ({ view: "skills", text: skillInfo(cwd).map(({ name, description }) => `- \`/${name}\` ${description}`).join("\n") }),
  },
  {
    name: "changes",
    description: "See the files changed in this chat",
    run({ checkpoints }) {
      const changes = checkpoints.changes();
      return { view: "changes", text: changes.length ? changes.map(({ path, added, removed }) => `- ${path} +${added} −${removed}`).join("\n") : "No files have changed in this chat." };
    },
  },
  { name: "undo", description: "Undo the file edits from the latest turn that made any", run: (session) => ({ text: session.undo() }) },
  { name: "compact", description: "Condense the chat to free up context", args: "[what to keep]", run: (session, args) => session.compact(args) },
  {
    name: "usage",
    description: "Show context size, tokens and cost",
    run({ state: { usage, compactAt } }) {
      return {
        text: [
          `- Context: ${tokens(usage.context)}, condensed at ${tokens(compactAt)} (${percent(usage.context, compactAt)} full)`,
          `- Input: ${tokens(usage.input)}, of which ${tokens(usage.cached)} came from the cache`,
          `- Output: ${tokens(usage.output)}`,
          `- Estimated cost: ${usage.cost ? `${money(usage.cost)}, counting Claude models only, without web searches or summaries` : "not known for this model"}`,
        ].join("\n"),
      };
    },
  },
  {
    name: "servers",
    description: "Show connected MCP servers",
    async run({ mcp, ready }) {
      await ready;
      if (!mcp.status.length) return { text: "No servers are set up. Add them under `mcp` in ~/.moth/settings.json." };
      return { text: mcp.status.map(({ name, tools, error }) => `- ${name}: ${error ?? `${tools} tools`}`).join("\n") };
    },
  },
  {
    name: "rules",
    description: "Show what is always allowed or blocked here",
    run({ cwd }) {
      const settings = loadSettings();
      const project = settings.projects[cwd];
      const list = (rules: string[]) => (rules.length ? rules.map((rule) => `\`${rule}\``).join(", ") : "nothing");
      return { text: `- Allowed: ${list([...settings.allow, ...(project?.allow ?? [])])}\n- Blocked: ${list([...settings.deny, ...(project?.deny ?? [])])}\n\nEdit these in ~/.moth/settings.json.` };
    },
  },
  {
    name: "trust",
    description: "Allow this project's own hooks, servers and rules",
    run(session) {
      updateProject(session.cwd, { trusted: true });
      return { text: "This project's settings are trusted. They apply from the next chat, so run /new." };
    },
  },
  {
    name: "key",
    description: "Add an API key from any provider",
    args: "[provider] [key]",
    async run(session, args) {
      if (!args) return { view: "settings", text: "Quit and run `moth key` to enter a key without showing it on screen, or type /key followed by the key." };
      const words = args.split(/\s+/);
      const { name } = saveKey(words.at(-1)!, words.length > 1 ? words[0] : undefined);
      const text = `The ${name} key is saved in ~/.moth/credentials.json, readable only by you.`;
      if (isUsable(session.state.model)) return { text: `${text} Choose a model with /model.` };
      const next = await chooseModel(session, "");
      return { ...next, text: [text, next.text].filter(Boolean).join(" ") };
    },
  },
  {
    name: "rename",
    description: "Rename this chat",
    args: "<title>",
    run(session, args) {
      if (!args) throw new Error("Add a title after /rename.");
      session.rename(args);
      return { text: `Renamed to ${args}.` };
    },
  },
  { name: "export", description: "Save this chat as Markdown in the project", run: (session) => ({ text: `Saved to ${exportChat(session)}.` }) },
];

export function listCommands(cwd: string): CommandInfo[] {
  const skills = skillInfo(cwd).map(({ name, description }) => ({ name, description, args: "[request]" }));
  return [...commands.map(({ name, description, args }) => ({ name, description, args })), ...skills];
}

/** Runs `/name args`. Returns undefined when the text is an ordinary message. */
export async function runCommand(session: Session, input: string): Promise<CommandResult | undefined> {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!match) return undefined;
  const [, name, args = ""] = match;
  if (name === "open") return { open: args };
  try {
    const command = commands.find((candidate) => candidate.name === name);
    if (command) return await command.run(session, args.trim());
    const prompt = skillPrompt(session.cwd, name!, args.trim());
    return prompt ? { prompt } : { text: `There is no command called /${name}. Type / to see the list.` };
  } catch (error) {
    return { text: (error as Error).message };
  }
}
