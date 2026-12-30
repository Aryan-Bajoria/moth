import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type Anthropic from "@anthropic-ai/sdk";
import type { Effort } from "../shared/types.ts";
import { type Provider, keyFor } from "./providers.ts";
import type { MessageParam, ModelReply } from "./stream.ts";
import type { Tool } from "./tools/tool.ts";

/** An answer from a provider that sending the same request again would not change. */
export class ApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Provider data that must come back unchanged, such as Gemini's thought signatures. */
  extra_content?: unknown;
}
type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | Part[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }
  | { role: "tool"; tool_call_id: string; content: string };

interface Chunk {
  error?: { message?: string; code?: number | string };
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
}

export interface ChatRequest {
  provider: Provider;
  model: string;
  effort: Effort;
  system: string;
  tools: Tool[];
  messages: MessageParam[];
}

export interface ChatEvents {
  onText?(text: string): void;
  onThinking?(text: string): void;
  onTool?(name: string): void;
}

const maxTries = 3;
const longestWait = 30_000;
const effortNames: Record<Effort, string> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };
/** Models that turned down an optional setting, and how many of the option sets below to skip. */
const skipped = new Map<string, number>();

type ResultContent = Anthropic.Beta.BetaToolResultBlockParam["content"];

function toParts(content: Exclude<ResultContent, undefined> | Anthropic.Beta.BetaContentBlockParam[]): Part[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.flatMap((block): Part[] => {
    if (block.type === "text") return [{ type: "text", text: block.text }];
    if (block.type === "image" && block.source.type === "base64") return [{ type: "image_url", image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` } }];
    if (block.type === "document") return [{ type: "text", text: "(This is a PDF. Moth cannot send PDFs to this model, so convert it to text first.)" }];
    return [];
  });
}

const textOf = (parts: Part[]) => parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

/** Translates the stored history. Replies from the same provider go back exactly as it sent them. */
export function toChatMessages(messages: MessageParam[], provider: string): ChatMessage[] {
  const result: ChatMessage[] = [];
  const addUser = (parts: Part[]) => {
    if (!parts.length) return;
    const last = result.at(-1);
    if (last?.role === "user") last.content = [...(last.content as Part[]), ...parts];
    else result.push({ role: "user", content: parts });
  };
  for (const { role, content = [], raw } of messages) {
    if (raw?.provider === provider) {
      result.push(raw.message);
      continue;
    }
    const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
    if (role === "assistant") {
      const calls = blocks.flatMap((block): ToolCall[] => (block.type === "tool_use" ? [{ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } }] : []));
      const text = textOf(toParts(blocks));
      if (text || calls.length) result.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    const images: Part[] = [];
    for (const block of blocks) {
      if (block.type !== "tool_result") continue;
      const parts = toParts(block.content ?? "");
      images.push(...parts.filter(({ type }) => type === "image_url"));
      result.push({ role: "tool", tool_call_id: block.tool_use_id, content: textOf(parts) || "(See the image in the next message.)" });
    }
    addUser([...images, ...toParts(blocks)]);
  }
  // Some servers accept only plain strings, so send parts just for images.
  return result.map((message) =>
    message.role === "user" && typeof message.content !== "string" && message.content.every(({ type }) => type === "text") ? { ...message, content: textOf(message.content) } : message,
  );
}

async function readError(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  let message = text.slice(0, 500);
  try {
    const parsed = JSON.parse(text);
    const { error = parsed } = Array.isArray(parsed) ? parsed[0] : parsed;
    message = typeof error === "string" ? error : (error.message ?? message);
  } catch {
    // Keep the plain text.
  }
  return new ApiError(message || response.statusText, response.status);
}

async function post(provider: Provider, body: object, signal?: AbortSignal): Promise<Response> {
  const key = keyFor(provider);
  if (!key && !provider.local) throw new ApiError(`No API key is set for ${provider.name}. Add one with /key, or choose another model with /model.`);
  for (let tries = 1; ; tries++) {
    const response = await fetch(`${provider.url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return response;
    const error = await readError(response);
    if ((response.status !== 429 && response.status < 500) || tries >= maxTries) throw error;
    const asked = Number(response.headers.get("retry-after")) * 1000;
    if (asked > longestWait) throw error;
    await wait(asked || 1000 * 2 ** tries, undefined, { signal });
  }
}

/** Drops optional settings one by one when a model turns the request down, since support varies. */
async function postWithOptions({ provider, model, effort }: ChatRequest, body: object, signal?: AbortSignal): Promise<Response> {
  const usage = { stream_options: { include_usage: true } };
  const optionSets = [{ ...usage, reasoning_effort: effortNames[effort] }, usage, {}];
  const name = `${provider.id}/${model}`;
  const start = skipped.get(name) ?? 0;
  let first: unknown;
  for (let index = start; index < optionSets.length; index++) {
    try {
      const response = await post(provider, { ...body, ...optionSets[index] }, signal);
      skipped.set(name, index);
      return response;
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 422)) throw error;
      first ??= error;
    }
  }
  throw first;
}

async function* readEvents(response: Response): AsyncGenerator<Chunk | "done"> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of response.body!) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data) yield data === "[DONE]" ? "done" : (JSON.parse(data) as Chunk);
    }
  }
}

const stopReasons: Record<string, ModelReply["stop_reason"]> = { length: "max_tokens", content_filter: "refusal" };

/** Sends one request to an OpenAI-compatible API and returns the reply in Moth's own shape. */
export async function chat(request: ChatRequest, events: ChatEvents = {}, signal?: AbortSignal): Promise<ModelReply> {
  const { provider, model, system, tools, messages } = request;
  const history: ChatMessage[] = [{ role: "system", content: system }, ...toChatMessages(messages, provider.id)];
  const functions = tools.map(({ name, description, schema }) => ({ type: "function", function: { name, description, parameters: schema } }));
  const body = { model, stream: true, messages: history, ...(functions.length ? { tools: functions } : {}) };
  const response = await postWithOptions(request, body, signal);

  const calls: (ToolCall & { index?: number })[] = [];
  let text = "";
  let reasoning = "";
  let finish = "";
  let usage: Chunk["usage"];
  for await (const chunk of readEvents(response)) {
    if (chunk === "done") {
      finish ||= "stop";
      break;
    }
    if (chunk.error) throw new ApiError(chunk.error.message ?? "The provider stopped the reply.", Number(chunk.error.code) || undefined);
    usage = chunk.usage ?? usage;
    const [choice] = chunk.choices ?? [];
    if (!choice) continue;
    finish = choice.finish_reason || finish;
    const { content, reasoning: plain, reasoning_content = plain, tool_calls = [] } = choice.delta ?? {};
    if (reasoning_content) {
      reasoning += reasoning_content;
      events.onThinking?.(reasoning_content);
    }
    if (content) {
      text += content;
      events.onText?.(content);
    }
    for (const { index, id, function: part = {}, extra_content } of tool_calls) {
      // Providers disagree on index and id: some send every parallel call with index 0, some repeat the id.
      let call = id ? calls.find((known) => known.id === id) : calls.findLast((known) => index === undefined || known.index === index);
      if (!call) {
        call = { index, id: id || `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: "", arguments: "" } };
        calls.push(call);
      }
      if (part.name && !call.function.name) {
        call.function.name = part.name;
        events.onTool?.(part.name);
      }
      call.function.arguments += part.arguments ?? "";
      if (extra_content) call.extra_content = extra_content;
    }
  }
  if (!finish) throw new Error("The connection closed before the reply was complete.");

  // Claude accepts only these characters in ids, and the user may switch to it later.
  const toolCalls = calls.map(({ index: _, id, ...call }) => ({ ...call, id: id.replace(/[^\w-]/g, "_") }));
  const truncated = finish === "length";
  const content = [
    ...(text ? [{ type: "text" as const, text, citations: null }] : []),
    ...toolCalls.map(({ id, function: { name, arguments: json } }) => ({ type: "tool_use" as const, id, name, input: truncated ? {} : JSON.parse(json || "{}") })),
  ];
  const message: ChatMessage = {
    role: "assistant",
    content: text || null,
    ...(toolCalls.length ? { tool_calls: truncated ? toolCalls.map((call) => ({ ...call, function: { ...call.function, arguments: "{}" } })) : toolCalls } : {}),
    ...(provider.echoReasoning && toolCalls.length ? { reasoning_content: reasoning } : {}),
  };
  const guess = (value: string) => Math.ceil(value.length / 3.5);
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    content,
    model: `${provider.id}/${model}`,
    stop_reason: stopReasons[finish] ?? (toolCalls.length ? "tool_use" : "end_turn"),
    usage: {
      input_tokens: (usage?.prompt_tokens ?? guess(JSON.stringify(body))) - cached,
      output_tokens: usage?.completion_tokens ?? guess(text + reasoning + JSON.stringify(toolCalls)),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
    },
    ...(content.length ? { raw: { provider: provider.id, message } } : {}),
  };
}
