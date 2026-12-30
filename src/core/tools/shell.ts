import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { clip, firstLine } from "../../shared/format.ts";
import { writeText } from "../files.ts";
import { inHome } from "../paths.ts";
import { defineTool, type ToolResult } from "./tool.ts";

const maxOutput = 30_000;
const maxKept = 5_000_000;
const defaultTimeout = 120;
const longestTimeout = 3600;

interface Shell {
  command: string;
  child: ChildProcess;
  output: string;
  /** How much of the output the agent has already read. */
  read: number;
  exit?: string;
  done: Promise<void>;
}

const quietEnv = { ...process.env, PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", TERM: "dumb", NO_COLOR: "1" };
const shellProgram = process.platform === "win32" ? "bash.exe" : "bash";

function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
    return;
  }
  const { pid } = child;
  const send = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  send("SIGTERM");
  setTimeout(() => child.exitCode === null && !child.signalCode && send("SIGKILL"), 2000).unref();
}

/** Commands started in one chat. Closing the chat stops the ones still running. */
export class Shells {
  private readonly running = new Map<string, Shell>();
  private count = 0;

  start(command: string, cwd: string, onOutput?: (text: string) => void): Shell {
    const child = spawn(shellProgram, ["-c", command], {
      cwd,
      env: quietEnv,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const shell: Shell = { command, child, output: "", read: 0, done: Promise.resolve() };
    const collect = (text: string) => {
      if (shell.output.length < maxKept) shell.output += text;
      onOutput?.(text);
    };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", collect);
    shell.done = new Promise((resolve) => {
      child.once("error", (error) => {
        shell.exit = `could not start: ${error.message}`;
        resolve();
      });
      child.once("close", (code, signal) => {
        shell.exit ??= signal ? `stopped by ${signal}` : `exit code ${code}`;
        resolve();
      });
    });
    return shell;
  }

  keep(shell: Shell): string {
    const id = `shell-${++this.count}`;
    this.running.set(id, shell);
    return id;
  }

  get(id: string): Shell {
    const shell = this.running.get(id);
    if (!shell) throw new Error(`There is no background command called ${id}.`);
    return shell;
  }

  stopAll() {
    for (const { child } of this.running.values()) killTree(child);
  }
}

/** Keeps the start and end of long output and saves all of it to a file the agent can read. */
function trim(output: string): string {
  if (output.length <= maxOutput) return output;
  const path = inHome("output", `${randomUUID()}.txt`);
  writeText(path, output);
  const half = maxOutput / 2;
  return `${output.slice(0, half)}\n\n(${output.length - maxOutput} characters left out. Full output: ${path})\n\n${output.slice(-half)}`;
}

const strip = (text: string) => text.replace(/\x1b\[[\d;?]*[ -/]*[@-~]/g, "");

export const bash = defineTool({
  name: "bash",
  description: `Run a shell command in the project folder. Each call starts a new shell, so a cd or variable does not carry over. Stops after ${defaultTimeout} seconds unless timeout says otherwise. Set background to true for servers and watchers, then use bash_output to read from them. Use read, find and search instead of cat, find and grep.`,
  input: z.object({
    command: z.string(),
    timeout: z.number().int().min(1).max(longestTimeout).optional().describe("Seconds"),
    background: z.boolean().optional(),
  }),
  title: ({ command, background }) => `${background ? "Start" : "Run"} ${clip(firstLine(command), 100)}`,
  access: ({ command }) => ({ kind: "run", command }),
  async run({ command, timeout = defaultTimeout, background }, { cwd, signal, output, shells }): Promise<ToolResult> {
    if (background) {
      const shell = shells.start(command, cwd);
      const id = shells.keep(shell);
      await Promise.race([shell.done, new Promise((resolve) => setTimeout(resolve, 1000))]);
      const state = shell.exit ? `ended with ${shell.exit}` : "running";
      shell.read = shell.output.length;
      return { content: `${id} is ${state}.\n${trim(strip(shell.output))}`.trim(), failed: Boolean(shell.exit && shell.exit !== "exit code 0") };
    }
    const shell = shells.start(command, cwd, (text) => output(strip(text)));
    const stop = () => killTree(shell.child);
    signal.addEventListener("abort", stop, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout * 1000);
    await shell.done;
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    signal.throwIfAborted();
    const text = trim(strip(shell.output).trimEnd());
    if (timedOut) return { content: `${text}\n\nStopped after ${timeout} seconds.`.trim(), failed: true };
    if (shell.exit === "exit code 0") return { content: text || "Finished with no output.", text };
    return { content: `${text}\n\nThe command ended with ${shell.exit}.`.trim(), failed: true };
  },
});

export const bashOutput = defineTool({
  name: "bash_output",
  description: "Read new output from a background command. Can wait for it to finish, or stop it.",
  input: z.object({
    id: z.string(),
    wait: z.number().int().min(1).max(600).optional().describe("Seconds to wait for it to finish"),
    stop: z.boolean().optional(),
  }),
  title: ({ id, stop }) => `${stop ? "Stop" : "Check"} ${id}`,
  async run({ id, wait, stop }, { shells, signal }) {
    const shell = shells.get(id);
    if (stop) killTree(shell.child);
    if ((wait || stop) && !shell.exit) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, (wait ?? 3) * 1000);
        signal.addEventListener("abort", finish, { once: true });
        void shell.done.then(finish);
      });
    }
    signal.throwIfAborted();
    const fresh = strip(shell.output.slice(shell.read));
    shell.read = shell.output.length;
    return `${id} is ${shell.exit ? `finished with ${shell.exit}` : "running"}.\n${trim(fresh) || "No new output."}`;
  },
});
