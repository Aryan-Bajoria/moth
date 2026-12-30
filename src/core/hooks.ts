import { spawn } from "node:child_process";
import { globToRegExp } from "./tools/search.ts";
import type { Hooks } from "./settings.ts";

const blockCode = 2;
const timeout = 60_000;

interface HookResult {
  blocked?: string;
  output: string;
}

function runHook(command: string, input: string, cwd: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, timeout });
    let out = "";
    let err = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    child.on("error", (error) => resolve({ code: 1, out, err: error.message }));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Runs matching hooks in order. Each gets JSON on stdin, and exit code 2 blocks the action. */
export async function runHooks(hooks: Hooks, event: keyof Hooks, data: { cwd: string; tool?: string } & Record<string, unknown>): Promise<HookResult> {
  const output: string[] = [];
  for (const { match, run } of hooks[event]) {
    if (match && !(data.tool && globToRegExp(match).test(data.tool))) continue;
    const { code, out, err } = await runHook(run, JSON.stringify({ event, ...data }), data.cwd);
    if (code === blockCode) return { blocked: err.trim() || "A hook blocked this.", output: output.join("\n") };
    if (code !== 0) output.push(`The hook "${run}" failed: ${err.trim() || `exit code ${code}`}`);
    else if (out.trim()) output.push(out.trim());
  }
  return { output: output.join("\n") };
}
