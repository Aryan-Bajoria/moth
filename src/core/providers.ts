import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readJson, writeJson } from "./files.ts";
import { inHome } from "./paths.ts";
import { loadSettings } from "./settings.ts";

export interface Provider {
  id: string;
  name: string;
  /** Base address of an OpenAI-compatible API. Anthropic has its own protocol and needs none. */
  url?: string;
  env?: string;
  /** How this provider's keys begin, when that tells them apart. */
  key?: RegExp;
  /** Runs on this computer and needs no key. */
  local?: boolean;
  /** Wants the model's reasoning sent back with its tool calls. */
  echoReasoning?: boolean;
}

export type CredentialSource = "saved" | "environment" | "profile";

const builtIn: Provider[] = [
  { id: "anthropic", name: "Anthropic", env: "ANTHROPIC_API_KEY", key: /^sk-ant-/ },
  { id: "openai", name: "OpenAI", url: "https://api.openai.com/v1", env: "OPENAI_API_KEY", key: /^sk-(proj|svcacct|admin)-/ },
  { id: "gemini", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", env: "GEMINI_API_KEY", key: /^AIza/ },
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1", env: "OPENROUTER_API_KEY", key: /^sk-or-/ },
  { id: "xai", name: "xAI", url: "https://api.x.ai/v1", env: "XAI_API_KEY", key: /^xai-/ },
  { id: "groq", name: "Groq", url: "https://api.groq.com/openai/v1", env: "GROQ_API_KEY", key: /^gsk_/ },
  { id: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com/v1", env: "DEEPSEEK_API_KEY", echoReasoning: true },
  { id: "mistral", name: "Mistral", url: "https://api.mistral.ai/v1", env: "MISTRAL_API_KEY" },
  { id: "together", name: "Together AI", url: "https://api.together.xyz/v1", env: "TOGETHER_API_KEY" },
  { id: "ollama", name: "Ollama", url: "http://localhost:11434/v1", local: true },
  { id: "lmstudio", name: "LM Studio", url: "http://localhost:1234/v1", local: true },
];

export const anthropic = builtIn[0]!;

/** Built-in providers plus the user's own. A user's entry replaces a built-in one with the same id. */
export function listProviders(): Provider[] {
  const own = Object.entries(loadSettings().providers).map(([id, { name = id, ...rest }]) => ({ id, name, ...rest }));
  return [...builtIn.filter(({ id }) => !own.some((provider) => provider.id === id)), ...own];
}

/** Claude models go by their plain id. Every other model is `provider/model`. */
export function findModel(id: string): { provider?: Provider; model: string } {
  const slash = id.indexOf("/");
  if (slash < 0) return { provider: anthropic, model: id };
  return { provider: listProviders().find((provider) => provider.id === id.slice(0, slash)), model: id.slice(slash + 1) };
}

const keyFile = inHome("credentials.json");
const savedKeys = () => readJson<Record<string, string>>(keyFile, {});

export const savedKey = (id: string): string | undefined => savedKeys()[id];
export const keyFor = ({ id, env }: Provider): string | undefined => savedKey(id) ?? (env ? process.env[env] : undefined);

/** Saves a key and returns its provider, which most keys give away by how they begin. */
export function saveKey(text: string, id?: string): Provider {
  const key = text.trim();
  if (!/^\S{8,}$/.test(key)) throw new Error("That does not look like an API key.");
  const providers = listProviders();
  const detected = providers.find((provider) => provider.key?.test(key));
  const provider = id ? providers.find((candidate) => candidate.id === id.toLowerCase()) : detected;
  const names = providers.filter(({ local }) => !local).map((candidate) => candidate.id);
  if (!provider) throw new Error(`${id ? `There is no provider called ${id}` : "This key does not show which provider it is for"}. Name one of: ${names.join(", ")}.`);
  if (detected && detected !== provider && provider.key) throw new Error(`That looks like a key for ${detected.name}, not ${provider.name}.`);
  writeJson(keyFile, { ...savedKeys(), [provider.id]: key });
  return provider;
}

export function removeKey(id: string) {
  const { [id]: _, ...rest } = savedKeys();
  writeJson(keyFile, rest);
}

/** Where a provider's credential comes from, without ever returning it. */
export function credentialSource(provider: Provider): CredentialSource | undefined {
  if (savedKey(provider.id)) return "saved";
  if (keyFor(provider)) return "environment";
  if (provider !== anthropic) return undefined;
  if (process.env.ANTHROPIC_AUTH_TOKEN) return "environment";
  const profiles = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "anthropic");
  return process.env.ANTHROPIC_PROFILE || existsSync(profiles) ? "profile" : undefined;
}

export const hasAnyKey = () => listProviders().some(credentialSource);

export function isUsable(model: string): boolean {
  const { provider } = findModel(model);
  return Boolean(provider && (provider.local || credentialSource(provider)));
}

/** Summaries stay with the provider of the chat, so its text never reaches a second company. */
export const helperFor = (model: string, helper: string) => (findModel(model).provider?.id === findModel(helper).provider?.id ? helper : model);
