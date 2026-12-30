import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Answer, Ask, FileDiff, Mode, Todo } from "../../shared/types.ts";
import type { Checkpoints } from "../checkpoints.ts";
import type { Shells } from "./shell.ts";

export type Access =
  /** Only reads inside the project, or touches nothing outside the chat. */
  | { kind: "free" }
  | { kind: "read"; path: string }
  | { kind: "edit"; path: string; diff?: FileDiff }
  | { kind: "run"; command: string }
  | { kind: "external"; detail: string };

export type ResultContent = Exclude<Anthropic.Beta.BetaToolResultBlockParam["content"], string | undefined>;

export interface ToolResult {
  content: string | ResultContent;
  /** What the user sees when they open the call. Defaults to the content when it is text. */
  text?: string;
  diff?: FileDiff;
  failed?: boolean;
  /** Replaces the call's one-line title when the result says it better. */
  title?: string;
}

export interface ToolContext {
  cwd: string;
  signal: AbortSignal;
  callId: string;
  checkpoints: Checkpoints;
  shells: Shells;
  output(text: string): void;
  ask(ask: Omit<Ask, "id">): Promise<Answer>;
  setMode(mode: Mode): void;
  setTodos(todos: Todo[]): void;
  /** Runs a helper agent whose steps show under the call that started it. */
  runAgent(prompt: string, agent: string, callId: string): Promise<string>;
}

export interface Tool<Input = any> {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  parse(input: unknown): Input;
  /** Safe to run at the same time as other parallel calls. */
  parallel?(input: Input): boolean;
  title(input: Input, cwd: string): string;
  access(input: Input, cwd: string): Access;
  run(input: Input, context: ToolContext): Promise<ToolResult | string>;
}

interface Definition<S extends z.ZodType> extends Omit<Tool<z.infer<S>>, "schema" | "parse" | "access"> {
  input: S;
  access?: Tool<z.infer<S>>["access"];
}

export function defineTool<S extends z.ZodType>({ input, access, ...rest }: Definition<S>): Tool<z.infer<S>> {
  const { $schema: _, ...schema } = z.toJSONSchema(input, { io: "input" });
  return {
    ...rest,
    schema,
    access: access ?? (() => ({ kind: "free" })),
    parse(value) {
      const result = input.safeParse(value);
      if (!result.success) throw new Error(`The input does not fit this tool:\n${z.prettifyError(result.error)}`);
      return result.data;
    },
  };
}

export const toApiTool = ({ name, description, schema }: Tool): Anthropic.Beta.BetaTool => ({
  name,
  description,
  input_schema: schema as Anthropic.Beta.BetaTool["input_schema"],
  eager_input_streaming: true,
});
