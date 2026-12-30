import type Anthropic from "@anthropic-ai/sdk";
import type { Answer, Ask, Effort, FileDiff, Usage } from "../shared/types.ts";
import { modelName, toUsage } from "./models.ts";
import { decide } from "./permissions.ts";
import { runHooks } from "./hooks.ts";
import type { ProjectConfig } from "./settings.ts";
import { Interrupted, type MessageParam, type ModelReply, type Output, streamMessage, toHistory } from "./stream.ts";
import type { Access, Tool, ToolContext, ToolResult } from "./tools/tool.ts";
import { diffText } from "./diff.ts";
import { display } from "./paths.ts";
import { readText } from "./files.ts";
import type { Mode } from "../shared/types.ts";

type ToolUse = Anthropic.Beta.BetaToolUseBlock;
type ResultBlock = Anthropic.Beta.BetaToolResultBlockParam;

const maxPauses = 20;
const maxShownText = 20_000;

interface AgentOptions {
  model: string;
  effort(): Effort;
  system(): [string, string];
  tools: Tool[];
  web: boolean;
  config: ProjectConfig;
  mode(): Mode;
  output: Output;
  signal: AbortSignal;
  context: Omit<ToolContext, "callId" | "output">;
  history(): MessageParam[];
  push(message: MessageParam): void;
  /** Called after tool results are stored, before the next request. */
  between?(): Promise<void>;
  /** Messages the user sent while the agent was working. */
  takeQueued?(): string[];
  onUsage(usage: Usage): void;
  onRule(rule: string): void;
  ask(ask: Omit<Ask, "id">): Promise<Answer>;
}

/** Shows an edit before it happens by running it against the current file. */
function previewDiff(tool: Tool, input: { old?: string; new?: string; content?: string; all?: boolean }, access: Access, cwd: string): FileDiff | undefined {
  if (access.kind !== "edit") return undefined;
  const before = readText(access.path) ?? "";
  const { old = "", new: next = "", content, all } = input;
  const after = tool.name === "write" ? (content ?? "") : all ? before.replaceAll(old, () => next) : before.replace(old, () => next);
  return diffText(display(access.path, cwd), before, after);
}

function describe(access: Access): string | undefined {
  if (access.kind === "run") return access.command;
  if (access.kind === "external") return access.detail;
  return undefined;
}

export class Agent {
  private readonly options: AgentOptions;

  constructor(options: AgentOptions) {
    this.options = options;
  }

  /** Works until the model finishes its turn. Returns the text of the last reply. */
  async run(): Promise<string> {
    const { options } = this;
    const { output, signal } = options;
    let pauses = 0;
    let container: string | undefined;
    while (true) {
      signal.throwIfAborted();
      const { model, tools, web } = options;
      const message = await streamMessage(
        { model, tools, web, effort: options.effort(), system: options.system(), messages: options.history(), container },
        output,
        signal,
      );
      container = message.container?.id ?? container;
      options.onUsage(toUsage(message.model, message.usage));
      const calls = message.content.filter((block) => block.type === "tool_use") as ToolUse[];

      if (message.stop_reason === "refusal") {
        const reason = message.stop_details?.type === "refusal" ? message.stop_details.explanation : undefined;
        this.notice(reason ?? `${modelName(model)} declined this request.`, "error");
        return "";
      }
      if (message.content.length) options.push(toHistory(message));
      if (message.stop_reason === "pause_turn" && ++pauses <= maxPauses) continue;

      const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
      if (!calls.length) {
        if (message.stop_reason === "max_tokens") this.notice("The reply reached the length limit and was cut off.");
        return text;
      }
      const results = message.stop_reason === "tool_use" ? await this.runCalls(calls) : calls.map(cutOff);
      const waiting = hasOpenServerCall(message);
      const queued = waiting ? [] : (options.takeQueued?.() ?? []);
      options.push({ role: "user", content: [...results, ...queued.map(asInterjection)] });
      signal.throwIfAborted();
      if (!waiting) await options.between?.();
    }
  }

  private notice(text: string, tone?: "error") {
    const id = this.options.output.nextId();
    this.options.output.add({ type: "notice", id, text, tone });
    this.options.output.commit(id);
  }

  /** Runs neighboring read-only calls together and everything else one at a time, in order. */
  private async runCalls(calls: ToolUse[]): Promise<ResultBlock[]> {
    const results: ResultBlock[] = [];
    let group: ToolUse[] = [];
    const flush = async () => {
      results.push(...(await Promise.all(group.map((call) => this.runCall(call)))));
      group = [];
    };
    for (const call of calls) {
      const tool = this.options.tools.find(({ name }) => name === call.name);
      if (tool?.parallel?.(call.input)) {
        group.push(call);
        continue;
      }
      await flush();
      results.push(await this.runCall(call));
    }
    await flush();
    return results;
  }

  private async runCall(call: ToolUse): Promise<ResultBlock> {
    const { output, signal, tools, context } = this.options;
    const id = output.nextId();
    let started = Date.now();
    output.add({ type: "tool", id, name: call.name, title: call.name, status: "running", text: "" });
    try {
      signal.throwIfAborted();
      const tool = tools.find(({ name }) => name === call.name);
      if (!tool) throw new Error(`There is no tool called ${call.name}.`);
      const input = tool.parse(call.input);
      const title = tool.title(input, context.cwd);
      output.set(id, { title });
      output.activity(title);
      await this.permit(tool, input, title);
      started = Date.now();
      const result = await this.guarded(tool, input, id);
      const text = result.text ?? (typeof result.content === "string" ? result.content : "");
      output.set(id, {
        status: result.failed ? "failed" : "done",
        text: text.length > maxShownText ? `${text.slice(0, maxShownText)}\n…` : text,
        ms: Date.now() - started,
        ...(result.diff ? { diff: result.diff } : {}),
        ...(result.title ? { title: result.title } : {}),
      });
      return { type: "tool_result", tool_use_id: call.id, content: result.content, ...(result.failed ? { is_error: true } : {}) };
    } catch (error) {
      const text = signal.aborted ? "The user stopped this." : error instanceof Error ? error.message : String(error);
      output.set(id, { status: "failed", text, ms: Date.now() - started });
      return { type: "tool_result", tool_use_id: call.id, content: text, is_error: true };
    } finally {
      output.commit(id);
    }
  }

  private async guarded(tool: Tool, input: any, id: string): Promise<ToolResult> {
    const { config, context, output } = this.options;
    const { cwd } = context;
    const before = await runHooks(config.hooks, "beforeTool", { cwd, tool: tool.name, input });
    if (before.blocked) throw new Error(before.blocked);
    const value = await tool.run(input, { ...context, callId: id, output: (text) => output.append(id, text) });
    const result = typeof value === "string" ? { content: value } : value;
    const after = await runHooks(config.hooks, "afterTool", { cwd, tool: tool.name, input, failed: Boolean(result.failed) });
    const note = after.blocked ?? after.output;
    if (!note) return result;
    const blocks = typeof result.content === "string" ? [{ type: "text" as const, text: result.content }] : result.content;
    return { ...result, text: result.text ?? (typeof result.content === "string" ? result.content : ""), content: [...blocks, { type: "text", text: `Hook output:\n${note}` }] };
  }

  private async permit(tool: Tool, input: any, title: string) {
    const { config, context, mode, ask, onRule } = this.options;
    const access = tool.access(input, context.cwd);
    const check = () => decide({ tool: tool.name, access, mode: mode(), cwd: context.cwd, allow: config.allow, deny: config.deny });
    const verdict = check();
    if (verdict.kind === "allow") return;
    if (verdict.kind === "deny") throw new Error(verdict.reason);
    const answer = await ask({
      kind: "permission",
      title,
      detail: describe(access),
      diff: previewDiff(tool, input, access, context.cwd),
      choices: [
        { id: "yes", label: "Allow" },
        ...(verdict.rule ? [{ id: "always", label: "Always allow in this project", hint: verdict.rule }] : []),
        { id: "no", label: "Decline" },
      ],
      allowText: true,
    });
    const [choice] = answer.choices;
    if (choice === "always" && verdict.rule) onRule(verdict.rule);
    else if (choice !== "yes") {
      throw new Error(`The user declined this.${answer.text ? ` They said: ${answer.text}` : " Do not try it another way. Ask what they would prefer if it is not clear."}`);
    }
  }
}

const cutOff = (call: ToolUse): ResultBlock => ({
  type: "tool_result",
  tool_use_id: call.id,
  content: "This call was cut off before it was complete, so it did not run. Send it again in smaller parts.",
  is_error: true,
});

const asInterjection = (text: string) => ({ type: "text" as const, text: `The user sent this message while you were working:\n\n${text}` });

function hasOpenServerCall(message: ModelReply): boolean {
  const finished = new Set(message.content.flatMap((block) => ("tool_use_id" in block ? [block.tool_use_id] : [])));
  return message.content.some((block) => block.type === "server_tool_use" && !finished.has(block.id));
}

export { Interrupted };
