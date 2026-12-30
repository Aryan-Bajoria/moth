import type Anthropic from "@anthropic-ai/sdk";
import type { Effort, Item } from "../shared/types.ts";
import { getClient } from "./client.ts";
import { ApiError, type ChatMessage, chat } from "./openai.ts";
import { anthropic, findModel } from "./providers.ts";
import { type Tool, toApiTool } from "./tools/tool.ts";

type Message = Anthropic.Beta.BetaMessage;
type Block = Message["content"][number];
/** A stored message. Replies from other providers also keep their original form, to send back unchanged. */
export type MessageParam = Anthropic.Beta.BetaMessageParam & { raw?: { provider: string; message: ChatMessage } };

type ReplyUsage = Pick<Message["usage"], "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens">;
export type ModelReply = Pick<Message, "stop_reason"> &
  Partial<Pick<Message, "container" | "stop_details">> & {
    content: (Block | { type: "tool_use"; id: string; name: string; input: unknown })[];
    model: string;
    usage: ReplyUsage;
    raw?: MessageParam["raw"];
  };

/** Receives what one agent does. A helper agent's output nests under the call that started it. */
export interface Output {
  nextId(): string;
  add(item: Item): void;
  append(id: string, text: string): void;
  set(id: string, change: Record<string, unknown>): void;
  drop(id: string): void;
  commit(id: string): void;
  activity(text: string): void;
}

export interface Request {
  model: string;
  effort: Effort;
  system: [string, string];
  tools: Tool[];
  web: boolean;
  messages: MessageParam[];
  container?: string;
}

const maxAttempts = 3;
const maxTokens = 128_000;
const betas = ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"];
const webTools: Anthropic.Beta.BetaToolUnion[] = [
  { type: "web_search_20260318", name: "web_search" },
  { type: "web_fetch_20260318", name: "web_fetch" },
];

const toParams = ({ model, effort, system, tools, web, messages, container }: Request) => ({
  model,
  max_tokens: maxTokens,
  betas,
  fallbacks: "default" as const,
  thinking: { type: "adaptive" as const, display: "summarized" as const, block_binding: { prefix_mismatch_behavior: "drop_block" as const } },
  output_config: { effort },
  cache_control: { type: "ephemeral" as const },
  system: [
    { type: "text" as const, text: system[0], cache_control: { type: "ephemeral" as const } },
    { type: "text" as const, text: system[1] },
  ],
  tools: [...tools.map(toApiTool), ...(web ? webTools : [])],
  messages: messages.map(({ raw: _, ...message }) => message as Anthropic.Beta.BetaMessageParam),
  ...(container ? { container } : {}),
});

function webTitle({ name, input }: Extract<Block, { type: "server_tool_use" }>): string {
  const { query, url } = input as { query?: string; url?: string };
  if (query) return `Search the web for ${query}`;
  return url ? `Fetch ${url}` : `Use ${name.replaceAll("_", " ")}`;
}

/** Turns streamed text into items, one for each unbroken run of the same kind. */
class Writer {
  /** Items that were started, so a failed attempt can take them back. */
  readonly open = new Set<string>();
  text = "";
  private id = "";
  private kind = "";
  private readonly output: Output;

  constructor(output: Output) {
    this.output = output;
  }

  write(type: "text" | "note", text: string) {
    if (!text) return;
    const { output } = this;
    if (this.kind !== type) this.end();
    if (!this.id) {
      this.id = output.nextId();
      this.kind = type;
      this.open.add(this.id);
      output.add({ type, id: this.id, text: "" });
      output.activity(type === "text" ? "Writing" : "Thinking");
    }
    output.append(this.id, text);
    if (type === "text") this.text += text;
  }

  end() {
    if (this.id) this.output.commit(this.id);
    this.id = "";
    this.kind = "";
  }
}

async function askOther({ model: id, effort, system, tools, messages }: Request, output: Output, signal: AbortSignal, writer: Writer): Promise<ModelReply> {
  const { provider, model } = findModel(id);
  if (!provider) throw new ApiError(`There is no provider for the model ${id}. Choose another with /model.`);
  const events = {
    onText: (text: string) => writer.write("text", text),
    onThinking: (text: string) => writer.write("note", text),
    onTool: (name: string) => output.activity(`Preparing ${name}`),
  };
  const reply = await chat({ provider, model, effort, system: system.join("\n\n"), tools, messages }, events, signal);
  writer.end();
  return reply;
}

/** Sends one request and turns its events into items. Tool calls are left to the caller. */
async function askClaude(request: Request, output: Output, signal: AbortSignal, writer: Writer): Promise<Message> {
  const client = await getClient();
  const stream = client.beta.messages.stream(toParams(request), { signal });
  for await (const event of stream) {
    if (event.type === "content_block_start") {
      const { type } = event.content_block;
      if (type === "thinking") output.activity("Thinking");
      if (type === "tool_use") output.activity(`Preparing ${event.content_block.name}`);
      if (type === "server_tool_use") output.activity("Searching the web");
    }
    if (event.type === "content_block_delta") {
      const { delta } = event;
      if (delta.type === "text_delta") writer.write("text", delta.text);
      if (delta.type === "thinking_delta") writer.write("note", delta.thinking);
    }
    if (event.type === "content_block_stop") {
      writer.end();
      const block = stream.currentMessage?.content[event.index];
      if (block?.type === "server_tool_use" && block.name.startsWith("web")) {
        const webId = output.nextId();
        output.add({ type: "tool", id: webId, name: block.name, title: webTitle(block), status: "done", text: "" });
        output.commit(webId);
      }
    }
  }
  return stream.finalMessage();
}

export class Interrupted extends Error {
  readonly partial: string;
  constructor(partial: string) {
    super("Interrupted");
    this.partial = partial;
  }
}

/**
 * Retries when the connection drops or a tool input arrives as broken JSON. The SDK already
 * retries failed requests, so API errors pass through.
 */
export async function streamMessage(request: Request, output: Output, signal: AbortSignal): Promise<ModelReply> {
  const { default: Sdk } = await import("@anthropic-ai/sdk");
  const ask = findModel(request.model).provider === anthropic ? askClaude : askOther;
  for (let tries = 1; ; tries++) {
    const writer = new Writer(output);
    try {
      output.activity("Thinking");
      return await ask(request, output, signal, writer);
    } catch (error) {
      if (signal.aborted) {
        writer.end();
        throw new Interrupted(writer.text);
      }
      const answered = error instanceof ApiError || (error instanceof Sdk.APIError && !(error instanceof Sdk.APIConnectionError));
      if (answered || tries >= maxAttempts) throw error;
      for (const id of writer.open) output.drop(id);
      output.activity("Reconnecting");
    }
  }
}

/**
 * Prepares a reply for the history. After a mid-reply fallback, the API wants the declined
 * model's reasoning and unfinished calls removed, and everything else sent back unchanged.
 */
export function toHistory(message: ModelReply): MessageParam {
  const boundary = message.content.findLastIndex((block) => block.type === "fallback");
  const resultFor = new Set(message.content.flatMap((block) => ("tool_use_id" in block ? [block.tool_use_id] : [])));
  const content = message.content.filter((block, index) => {
    if (index >= boundary) return true;
    if (block.type === "server_tool_use") return resultFor.has(block.id);
    return !["thinking", "redacted_thinking", "tool_use"].includes(block.type);
  });
  return { role: "assistant", content: content as Anthropic.Beta.BetaContentBlockParam[], ...(message.raw ? { raw: message.raw } : {}) };
}
