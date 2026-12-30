import { join, sep } from "node:path";
import type { Mode } from "../shared/types.ts";
import { globToRegExp } from "./tools/search.ts";
import type { Access } from "./tools/tool.ts";
import { display, isInside } from "./paths.ts";

type Verdict =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  /** `rule` is what "always allow" would save. Missing when the action should be asked about every time. */
  | { kind: "ask"; rule?: string };

const readOnlyCommands = [
  /^(pwd|ls|whoami|uname|which|wc)(\s|$)/,
  /^date( \+\S+)?$/,
  /^git (status|log|show|diff|rev-parse|ls-files|blame)(\s|$)/,
  /^git branch( --show-current| -a| -v| -vv| --list)?$/,
  /^(node|npm|python3?|go|cargo|rustc|git|bun|deno|pnpm|yarn) (--version|-v|-V|version)$/,
];
const riskyGitFlag = /\s--?(output|ext-diff|no-index|textconv|open-files-in-pager|exec)\b/;

/** Splits a command into its parts, or returns undefined when shell syntax could hide another command. */
function commandParts(command: string): string[] | undefined {
  if (/[`<>()\\{}#]|\$|(^|[^&])&([^&]|$)/.test(command)) return undefined;
  const parts = command.split(/&&|\|\||[;|\n]/).map((part) => part.trim());
  return parts.every(Boolean) ? parts : undefined;
}

const isReadOnly = (command: string) =>
  commandParts(command)?.every((part) => !riskyGitFlag.test(part) && readOnlyCommands.some((safe) => safe.test(part))) ?? false;

/** Programs that run whatever they are given, so a prefix rule for them would allow anything. */
const openEnded =
  /^(sudo|doas|env|xargs|eval|exec|sh|bash|zsh|fish|node|deno|bun|python3?|ruby|perl|php|ssh|scp|curl|wget|rm|mv|cp|dd|chmod|chown|kill|find|awk|sed|time|nohup|npx|pnpx|bunx|uvx|docker|kubectl|make)$/;

/** Suggests a rule for a command: a prefix such as `npm test *` for simple commands, else the exact text. */
export function ruleForCommand(command: string): string {
  const parts = commandParts(command);
  const words = command.trim().split(/\s+/);
  if (parts?.length !== 1 || openEnded.test(words[0]!) || words.length < 2 || words[1]!.startsWith("-")) return `bash(${command})`;
  const length = words[1] === "run" || words[1] === "exec" ? 3 : 2;
  return `bash(${words.slice(0, length).join(" ")} *)`;
}

function matchesCommand(pattern: string, command: string): boolean {
  if (!pattern.endsWith(" *")) return pattern === "*" || pattern === command.trim();
  const prefix = pattern.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

const parseRule = (rule: string) => /^([\w*-]+)(?:\(([\s\S]*)\))?$/.exec(rule);

function ruleApplies(rule: string, tool: string, access: Access, cwd: string, denying: boolean): boolean {
  const [, name, pattern] = parseRule(rule) ?? [];
  if (!name || !globToRegExp(name).test(tool)) return false;
  if (pattern === undefined || pattern === "*") return true;
  if (access.kind === "run") {
    const { command } = access;
    if (denying) return [command, ...command.split(/[;&|\n()`]+/)].some((part) => matchesCommand(pattern, part.trim()));
    const simple = commandParts(command)?.length === 1;
    return matchesCommand(pattern, command) && (simple || !pattern.endsWith(" *"));
  }
  if (access.kind === "edit" || access.kind === "read") {
    const matcher = globToRegExp(pattern);
    return matcher.test(display(access.path, cwd)) || matcher.test(access.path);
  }
  return false;
}

/** Every part of a compound command needs its own allow rule. */
function isAllowed(rules: string[], tool: string, access: Access, cwd: string): boolean {
  if (rules.some((rule) => ruleApplies(rule, tool, access, cwd, false))) return true;
  if (access.kind !== "run") return false;
  const parts = commandParts(access.command);
  return Boolean(
    parts && parts.length > 1 && parts.every((command) => isReadOnly(command) || rules.some((rule) => ruleApplies(rule, tool, { kind: "run", command }, cwd, false))),
  );
}

/** Files that decide what runs later, so they are asked about even when edits are accepted. */
const isSensitive = (path: string, cwd: string) =>
  [".git", ".moth"].some((name) => isInside(path, join(cwd, name)) || path.includes(`${sep}${name}${sep}`)) || /(^|[\\/])\.env(\.|$)/.test(path);

interface Request {
  tool: string;
  access: Access;
  mode: Mode;
  cwd: string;
  allow: string[];
  deny: string[];
}

export function decide({ tool, access, mode, cwd, allow, deny }: Request): Verdict {
  const denied = deny.find((rule) => ruleApplies(rule, tool, access, cwd, true));
  if (denied) return { kind: "deny", reason: `The user's settings block this (${denied}).` };
  if (access.kind === "free") return { kind: "allow" };

  const inside = access.kind === "read" || access.kind === "edit" ? isInside(access.path, cwd) : false;
  const readsOnly = (access.kind === "read" && inside) || (access.kind === "run" && isReadOnly(access.command));
  if (readsOnly) return { kind: "allow" };
  if (mode === "plan" && access.kind !== "read") {
    return { kind: "deny", reason: "Plan mode only allows reading. Finish the plan and call propose_plan." };
  }
  if (mode === "auto") return { kind: "allow" };
  const guarded = access.kind === "edit" && (!inside || isSensitive(access.path, cwd));
  const rules = guarded ? allow.filter((rule) => rule.includes("(")) : allow;
  if (isAllowed(rules, tool, access, cwd)) return { kind: "allow" };
  if (guarded) return { kind: "ask" };
  if (access.kind === "edit") return mode === "edit" ? { kind: "allow" } : { kind: "ask", rule: tool };
  if (access.kind === "run") return { kind: "ask", rule: ruleForCommand(access.command) };
  return access.kind === "external" ? { kind: "ask", rule: tool } : { kind: "ask", rule: `${tool}(${access.path})` };
}
