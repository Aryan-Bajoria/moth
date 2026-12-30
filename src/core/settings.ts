import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJson } from "./files.ts";
import { efforts } from "./models.ts";
import { inHome } from "./paths.ts";

const Hook = z.object({ match: z.string().optional(), run: z.string() });
const Hooks = z.object({
  sessionStart: z.array(Hook).default([]),
  beforeTool: z.array(Hook).default([]),
  afterTool: z.array(Hook).default([]),
  turnEnd: z.array(Hook).default([]),
});
const McpServer = z.union([
  z.object({ command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}) }),
  z.object({ url: z.url(), headers: z.record(z.string(), z.string()).default({}) }),
]);
const OwnProvider = z.object({ url: z.url().transform((url) => url.replace(/\/+$/, "")), name: z.string().optional(), env: z.string().optional(), local: z.boolean().optional() });
const Rules = {
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
};

const Settings = z.object({
  model: z.string().default("claude-opus-5-6"),
  helperModel: z.string().default("claude-haiku-5-5"),
  effort: z.enum(efforts).default("medium"),
  mode: z.enum(["ask", "edit", "plan", "auto"]).default("ask"),
  persona: z.string().default("engineer"),
  theme: z.enum(["system", "dark", "light"]).default("system"),
  memory: z.boolean().default(true),
  web: z.boolean().default(true),
  compactAt: z.number().int().min(20_000).max(900_000).default(200_000),
  ...Rules,
  hooks: Hooks.default(Hooks.parse({})),
  mcp: z.record(z.string().regex(/^[\w-]{1,32}$/), McpServer).default({}),
  providers: z.record(z.string().regex(/^[a-z][\w-]{0,31}$/), OwnProvider).default({}),
  projects: z.record(z.string(), z.object({ trusted: z.boolean().default(false), ...Rules })).default({}),
});
const ProjectSettings = z.object({ ...Rules, hooks: Hooks.default(Hooks.parse({})), mcp: Settings.shape.mcp });

export type Settings = z.infer<typeof Settings>;
export type Hooks = z.infer<typeof Hooks>;
export type McpServer = z.infer<typeof McpServer>;

const file = inHome("settings.json");

function parse<T extends z.ZodType>(schema: T, path: string): z.infer<T> {
  const result = schema.safeParse(readJson(path, {}));
  if (!result.success) throw new Error(`${path} has a problem:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export const loadSettings = (): Settings => parse(Settings, file);

export function saveSettings(change: Partial<Settings>): Settings {
  const next = Settings.parse({ ...loadSettings(), ...change });
  writeJson(file, next);
  return next;
}

const projectFile = (cwd: string) => join(cwd, ".moth", "settings.json");

export interface ProjectConfig {
  allow: string[];
  deny: string[];
  hooks: Hooks;
  mcp: Record<string, McpServer>;
  untrusted: boolean;
}

/**
 * Merges user settings with the project's own file. A cloned repository can carry hooks,
 * servers and allow rules that run commands, so those wait until the user trusts the folder.
 */
export function projectConfig(settings: Settings, cwd: string): ProjectConfig {
  const saved = settings.projects[cwd];
  const shared = existsSync(projectFile(cwd)) ? parse(ProjectSettings, projectFile(cwd)) : undefined;
  const trusted = shared && saved?.trusted ? shared : undefined;
  const events = Object.keys(settings.hooks) as (keyof Hooks)[];
  return {
    allow: [...settings.allow, ...(saved?.allow ?? []), ...(trusted?.allow ?? [])],
    deny: [...settings.deny, ...(saved?.deny ?? []), ...(shared?.deny ?? [])],
    hooks: Object.fromEntries(
      events.map((event) => [event, [...settings.hooks[event], ...(trusted?.hooks[event] ?? [])]]),
    ) as Hooks,
    mcp: { ...trusted?.mcp, ...settings.mcp },
    untrusted: Boolean(shared && !trusted),
  };
}

export function updateProject(cwd: string, change: { trusted?: boolean; allow?: string }) {
  const settings = loadSettings();
  const current = settings.projects[cwd] ?? { trusted: false, allow: [], deny: [] };
  const allow = change.allow ? [...new Set([...current.allow, change.allow])] : current.allow;
  return saveSettings({
    projects: { ...settings.projects, [cwd]: { ...current, trusted: change.trusted ?? current.trusted, allow } },
  });
}

/** Checks values from the command line and drops the ones that were not given. */
export function checkOverrides(values: Record<string, string | undefined>) {
  const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  const { model, effort, mode, persona } = Settings.shape;
  const result = z.object({ model, effort, mode, persona }).partial().safeParse(given);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return Object.fromEntries(Object.keys(given).map((key) => [key, result.data[key as keyof typeof result.data]])) as Partial<typeof result.data>;
}
