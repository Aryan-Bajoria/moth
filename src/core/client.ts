import type Anthropic from "@anthropic-ai/sdk";
import { ApiError, chat } from "./openai.ts";
import { anthropic, findModel, savedKey } from "./providers.ts";

let cached: { key: string | undefined; client: Anthropic } | undefined;

/** Loads the SDK on first use so the interface starts without waiting for it. */
export async function getClient(): Promise<Anthropic> {
  const key = savedKey(anthropic.id);
  if (cached?.key === key && cached) return cached.client;
  const { default: Sdk } = await import("@anthropic-ai/sdk");
  cached = { key, client: key ? new Sdk({ apiKey: key }) : new Sdk() };
  return cached.client;
}

/** One request with no tools, for summaries. */
export async function complete(model: string, system: string, input: string): Promise<string> {
  const { provider, model: name } = findModel(model);
  if (!provider) throw new ApiError(`There is no provider for the model ${model}.`);
  const messages = [{ role: "user" as const, content: input }];
  const message =
    provider === anthropic
      ? await (await getClient()).messages.stream({ model, max_tokens: 16_000, system, messages, output_config: { effort: "low" } }).finalMessage()
      : await chat({ provider, model: name, effort: "low", system, tools: [], messages });
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  if (message.stop_reason !== "end_turn" || !text.trim()) throw new Error(`The summary stopped early (${message.stop_reason}).`);
  return text.trim();
}

const advice: Record<number, string> = {
  401: "The API key was rejected. Set a new one with /key.",
  402: "The provider says this account is out of credit.",
  403: "This API key does not have access to that model.",
  404: "The API does not know this model. Choose another with /model.",
  429: "The API rate limit was reached. Wait a moment, then send the message again.",
};

/** Explains an API failure in terms of what the user can do next. */
export async function explainError(error: unknown): Promise<string> {
  const { default: Sdk } = await import("@anthropic-ai/sdk");
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Sdk.APIConnectionError || message === "fetch failed") return "Could not reach the API. Check the network connection and try again.";
  if (error instanceof Sdk.APIError || error instanceof ApiError) {
    const { status } = error;
    return status ? (advice[status] ?? `The API returned an error (${status}): ${message}`) : message;
  }
  return /authentication|apiKey|credential/i.test(message) ? "No API key is set. Add one with /key." : message;
}
