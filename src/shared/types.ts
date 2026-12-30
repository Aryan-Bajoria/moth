export type Mode = "ask" | "edit" | "plan" | "auto";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

interface Hunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

export interface FileDiff {
  path: string;
  added: number;
  removed: number;
  hunks: Hunk[];
}

export type Item =
  | { type: "user"; id: string; text: string; images?: number }
  | { type: "text"; id: string; text: string }
  | { type: "note"; id: string; text: string }
  | { type: "notice"; id: string; text: string; tone?: "error" }
  | ToolItem;

export interface ToolItem {
  type: "tool";
  id: string;
  name: string;
  title: string;
  status: "running" | "done" | "failed";
  text: string;
  diff?: FileDiff;
  children?: Item[];
  ms?: number;
}

interface Choice {
  id: string;
  label: string;
  hint?: string;
}

/** A question that blocks the turn until the user answers it. */
export interface Ask {
  id: string;
  kind: "permission" | "question" | "plan";
  title: string;
  detail?: string;
  diff?: FileDiff;
  choices: Choice[];
  multiple?: boolean;
  allowText?: boolean;
}

export interface Answer {
  choices: string[];
  text?: string;
}

export interface Todo {
  text: string;
  status: "pending" | "active" | "done";
}

export interface Usage {
  context: number;
  input: number;
  cached: number;
  output: number;
  cost: number;
}

export interface SessionState {
  id: string;
  title: string;
  cwd: string;
  busy: boolean;
  activity: string;
  busySince: number;
  mode: Mode;
  model: string;
  effort: Effort;
  persona: string;
  compactAt: number;
  todos: Todo[];
  asks: Ask[];
  queued: string[];
  usage: Usage;
}

export type SessionEvent =
  | { type: "add"; item: Item; parent?: string }
  | { type: "append"; id: string; text: string; parent?: string }
  | { type: "set"; id: string; change: Partial<ToolItem>; parent?: string }
  | { type: "drop"; id: string; parent?: string }
  | { type: "commit"; id: string; parent?: string }
  | { type: "state"; state: SessionState };

export interface SessionInfo {
  id: string;
  title: string;
  cwd: string;
  updated: number;
}

export interface Memory {
  id: string;
  text: string;
  /** `all`, or the absolute path of the project it belongs to. */
  scope: string;
  source: "user" | "agent";
  created: number;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  body: string;
  builtIn: boolean;
}

export interface SkillInfo {
  name: string;
  description: string;
  source: "preset" | "user" | "project";
}

export interface Option {
  label: string;
  hint?: string;
  command: string;
  current?: boolean;
}

export type View = "changes" | "memory" | "prompt" | "skills" | "settings";

export interface CommandResult {
  text?: string;
  /** Text to send to the agent as a user message. */
  prompt?: string;
  pick?: { title: string; options: Option[] };
  view?: View;
  /** Session to switch to. */
  open?: string;
}

export interface CommandInfo {
  name: string;
  description: string;
  args?: string;
}

export interface ImageInput {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
}
