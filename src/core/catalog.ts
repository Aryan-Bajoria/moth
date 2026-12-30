import { readJson, writeJson } from "./files.ts";
import { models } from "./models.ts";
import { inHome } from "./paths.ts";
import { type Provider, anthropic, credentialSource, findModel, keyFor, listProviders } from "./providers.ts";

interface Listed {
  id: string;
  name: string;
  hint: string;
  context?: number;
}

const file = inHome("models.json");
const freshFor = 10 * 60_000;
const unknownContext = 128_000;
const smallestLimit = 16_000;
const notForChat = /embed|whisper|tts|audio|realtime|transcri|speech|image|imagen|dall-e|veo|sora|moderation|rerank|guard|ocr|-instruct-0914/i;
const loaded = new Map<string, { time: number; models: Listed[] }>();

type ApiModel = { id: string; created?: number; context_length?: number; context_window?: number; max_context_length?: number };

async function fetchModels(provider: Provider): Promise<Listed[]> {
  const known = loaded.get(provider.id);
  if (known && Date.now() - known.time < freshFor) return known.models;
  const key = keyFor(provider);
  const response = await fetch(`${provider.url}/models`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(provider.local ? 1000 : 10_000),
  });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "the key was rejected" : `status ${response.status}`);
  const body = (await response.json()) as { data?: ApiModel[] } | ApiModel[];
  const found = (Array.isArray(body) ? body : (body.data ?? []))
    .filter(({ id }) => !notForChat.test(id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    .map(({ id, context_length, context_window, max_context_length }) => {
      const name = id.replace(/^models\//, "");
      return { id: `${provider.id}/${name}`, name, hint: provider.name, context: context_length ?? context_window ?? max_context_length };
    });
  loaded.set(provider.id, { time: Date.now(), models: found });
  const contexts = Object.fromEntries(found.flatMap(({ id, context }) => (context ? [[id, context]] : [])));
  writeJson(file, { ...readJson(file, {}), ...contexts });
  return found;
}

/** Every model the user can reach now: one list per provider with a key, plus local servers that answer. */
export async function availableModels(): Promise<{ models: Listed[]; problems: string[] }> {
  const providers = listProviders().filter((provider) => provider !== anthropic && (provider.local || credentialSource(provider)));
  const results = await Promise.allSettled(providers.map(fetchModels));
  const found = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  const problems = results.flatMap((result, index) => {
    const { name, local } = providers[index]!;
    return result.status === "rejected" && !local ? [`Could not list ${name} models: ${(result.reason as Error).message}.`] : [];
  });
  return { models: [...(credentialSource(anthropic) ? models : []), ...found], problems };
}

/** When to condense a chat. Models with less room than the user's setting are condensed earlier. */
export function compactLimit(model: string, wanted: number): number {
  if (findModel(model).provider === anthropic) return wanted;
  const context = readJson<Record<string, number>>(file, {})[model] ?? unknownContext;
  return Math.max(smallestLimit, Math.min(wanted, Math.floor(context * 0.8)));
}
