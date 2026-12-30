import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Answer, ImageInput, Item, SessionState } from "../shared/types.ts";
import { digestSource, listAllChats, listChats, removeChat, sessionFile } from "./chats.ts";
import { listCommands, runCommand } from "./commands.ts";
import { addMemory, editMemory, listMemories, memorySource, removeMemory } from "./memory.ts";
import { suggestFiles } from "./mentions.ts";
import { efforts, models } from "./models.ts";
import { expand, realPath } from "./paths.ts";
import { buildSystem, getPrompt, listPersonas, removePersona, savePersona, savePrompt, skillInfo } from "./prompt.ts";
import { Session, type SessionOptions } from "./session.ts";
import { credentialSource, helperFor, isUsable, listProviders, removeKey, saveKey } from "./providers.ts";
import { type Settings, loadSettings, saveSettings } from "./settings.ts";
import { readSummary, refreshSummary } from "./summary.ts";

/** Open chats, shared by every window connected to this process. */
export class Sessions {
  private readonly open = new Map<string, Session>();

  create(options: SessionOptions): Session {
    const cwd = realPath(resolve(options.cwd));
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`There is no folder at ${options.cwd}.`);
    const active = options.resume && this.open.get(options.resume);
    if (active) return active;
    if (options.resume && (!/^[\w-]+$/.test(options.resume) || !existsSync(sessionFile(cwd, options.resume)))) throw new Error("That chat no longer exists.");
    const session = new Session({ ...options, cwd });
    this.open.set(session.id, session);
    return session;
  }

  peek(id: string): Session | undefined {
    return this.open.get(id);
  }

  get(id: string): Session {
    const session = this.peek(id);
    if (!session) throw new Error("That chat is not open.");
    return session;
  }

  close(id: string) {
    this.open.get(id)?.close();
    this.open.delete(id);
  }

  closeAll() {
    for (const id of [...this.open.keys()]) this.close(id);
  }
}

/** Folders that complete a typed path. */
function suggestFolders(typed: string, home: string): string[] {
  const path = expand(typed || "~/", home);
  const inside = !typed || typed.endsWith("/");
  const parent = inside ? path : dirname(path);
  const start = inside ? "" : basename(path).toLowerCase();
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name.toLowerCase().startsWith(start))
      .map((entry) => join(parent, entry.name))
      .slice(0, 8);
  } catch {
    return [];
  }
}

const editable = ["theme", "memory", "web", "compactAt", "model", "effort", "mode", "persona", "helperModel"] as const;
type Editable = Pick<Settings, (typeof editable)[number]>;

/** Everything the app window can ask for. The API key goes in and never comes back out. */
export function createApi(sessions: Sessions, home: string) {
  const memoryView = (cwd: string) => ({
    memories: listMemories(cwd),
    summary: readSummary(memorySource(cwd)),
    history: readSummary(digestSource(cwd)),
  });
  const settingsView = () => {
    const settings = loadSettings();
    const providers = listProviders().filter(({ local }) => !local).map((provider) => ({ id: provider.id, name: provider.name, source: credentialSource(provider) }));
    return { ...(Object.fromEntries(editable.map((key) => [key, settings[key]])) as Editable), ready: isUsable(settings.model), providers };
  };
  const promptView = (cwd: string) => ({
    ...getPrompt(),
    personas: listPersonas(),
    full: buildSystem(cwd, "", loadSettings()).join("\n\n"),
  });

  return {
    home: () => ({ cwd: home, chats: listAllChats(), models: models.map(({ id, name, hint }) => ({ id, name, hint })), efforts, settings: settingsView() }),
    chats: listAllChats,
    open(cwd: string, resume?: string): { state: SessionState; items: Item[] } {
      const { state, items } = sessions.create({ cwd, resume });
      return { state, items };
    },
    send: (id: string, text: string, images: ImageInput[]) => sessions.get(id).send(text, images),
    /** Closes a chat that was opened but never used. */
    leave(id: string) {
      if (!sessions.peek(id)?.items.some(({ type }) => type === "user")) sessions.close(id);
    },
    interrupt: (id: string) => sessions.get(id).interrupt(),
    answer: (id: string, ask: string, answer: Answer) => sessions.get(id).answer(ask, answer),
    commands: listCommands,
    command: (id: string, text: string) => runCommand(sessions.get(id), text),
    files: suggestFiles,
    folders: suggestFolders,
    changes: (id: string) => sessions.get(id).checkpoints.changes(),
    removeChat(cwd: string, id: string) {
      sessions.close(id);
      removeChat(cwd, id);
      return listChats(cwd).length;
    },

    memory: memoryView,
    addMemory(cwd: string, text: string, everywhere: boolean) {
      addMemory(text, everywhere ? "all" : cwd, "user");
      return memoryView(cwd);
    },
    editMemory(cwd: string, id: string, text: string) {
      editMemory(id, { text });
      return memoryView(cwd);
    },
    removeMemory(cwd: string, id: string) {
      removeMemory(id);
      return memoryView(cwd);
    },
    async refreshMemory(cwd: string) {
      const { model, helperModel } = loadSettings();
      const helper = helperFor(model, helperModel);
      await Promise.all([memorySource(cwd), digestSource(cwd)].map((source) => refreshSummary(source, helper)));
      return memoryView(cwd);
    },

    prompt: promptView,
    savePrompt(cwd: string, text: string) {
      savePrompt(text);
      return promptView(cwd);
    },
    savePersona(cwd: string, persona: Parameters<typeof savePersona>[0]) {
      const id = savePersona(persona);
      return { id, ...promptView(cwd) };
    },
    removePersona(cwd: string, id: string) {
      removePersona(id);
      if (!listPersonas().some((persona) => persona.id === loadSettings().persona)) saveSettings({ persona: "engineer" });
      return promptView(cwd);
    },

    skills: skillInfo,
    settings: settingsView,
    saveSettings(change: Partial<Editable>) {
      saveSettings(Object.fromEntries(editable.filter((key) => key in change).map((key) => [key, change[key]])));
      return settingsView();
    },
    saveKey(key: string, provider: string) {
      saveKey(key, provider || undefined);
      return settingsView();
    },
    removeKey(provider: string) {
      removeKey(provider);
      return settingsView();
    },
  };
}

export type Api = ReturnType<typeof createApi>;
