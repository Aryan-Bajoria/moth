import type { Usage } from "../shared/types.ts";

interface Model {
  id: string;
  name: string;
  hint: string;
  /** Dollars per million tokens: input, cache read, output. */
  price: [number, number, number];
  longPrompt?: { above: number; price: [number, number, number] };
}

export const models: Model[] = [
  { id: "claude-opus-5-6", name: "Opus 5.6", hint: "Best default for coding", price: [4, 0.2, 20] },
  { id: "claude-sonnet-5-6", name: "Sonnet 5.6", hint: "Half the price of Opus", price: [2, 0.1, 10] },
  {
    id: "claude-haiku-5-5",
    name: "Haiku 5.5",
    hint: "Fastest and cheapest",
    price: [0.1, 0.01, 0.5],
    longPrompt: { above: 100_000, price: [0.5, 0.05, 2.5] },
  },
  { id: "claude-fable-5-2", name: "Fable 5.2", hint: "Hardest problems, highest price", price: [8, 0.2, 40] },
];

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;

export const modelName = (id: string) => models.find((model) => model.id === id)?.name ?? id.split("/").at(-1)!;

interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
}

export function toUsage(modelId: string, api: ApiUsage): Usage {
  const model = models.find(({ id }) => id === modelId);
  const cached = api.cache_read_input_tokens ?? 0;
  const written = api.cache_creation_input_tokens ?? 0;
  const prompt = api.input_tokens + cached + written;
  const long = model?.longPrompt && prompt > model.longPrompt.above;
  const [input, read, output] = (long ? model.longPrompt!.price : model?.price) ?? [0, 0, 0];
  return {
    context: prompt + api.output_tokens,
    input: prompt,
    cached,
    output: api.output_tokens,
    cost: (api.input_tokens * input + written * input * 1.25 + cached * read + api.output_tokens * output) / 1e6,
  };
}

export const emptyUsage = (): Usage => ({ context: 0, input: 0, cached: 0, output: 0, cost: 0 });

/** Totals add up; context is the size of the latest main request, not a sum. */
export const addUsage = (total: Usage, next: Usage, isMain = true): Usage => ({
  context: isMain ? next.context : total.context,
  input: total.input + next.input,
  cached: total.cached + next.cached,
  output: total.output + next.output,
  cost: total.cost + next.cost,
});
