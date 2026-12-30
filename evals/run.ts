// Runs the real agent on small projects and grades what it did. This calls the API, so it costs money.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import type { Item } from "../src/shared/types.ts";
import { type Outcome, type Scenario, scenarios } from "./scenarios.ts";

export type FileDiffs = Record<string, string>;

const { values: options } = parseArgs({
  options: {
    only: { type: "string" },
    runs: { type: "string", default: "1" },
    model: { type: "string" },
    effort: { type: "string" },
    prompt: { type: "string" },
  },
});
const cli = join(import.meta.dirname, "..", "dist", "cli.js");
const parallel = 4;
const timeout = 300_000;
const filler = /\b(delve|seamless|robust|leverag(e|ing)|elevate|great question|certainly|absolutely|let me know if|feel free|happy to help)\b/i;

function snapshot(root: string): FileDiffs {
  const paths = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1));
  return Object.fromEntries(paths.filter((path) => !path.startsWith(".git/")).map((path) => [path, readFileSync(join(root, path), "utf8")]));
}

function difference(before: FileDiffs, after: FileDiffs): FileDiffs {
  const paths = Object.keys({ ...before, ...after }).filter((path) => before[path] !== after[path]);
  return Object.fromEntries(paths.map((path) => [path, after[path] ?? ""]));
}

function writeFiles(root: string, files: FileDiffs) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function readMemories(home: string): string[] {
  try {
    return JSON.parse(readFileSync(join(home, "memory", "memories.json"), "utf8")).map((memory: { text: string }) => memory.text);
  } catch {
    return [];
  }
}

async function runScenario({ files, uncommitted = {}, persona, message, grade }: Scenario) {
  const root = mkdtempSync(join(tmpdir(), "moth-eval-"));
  const [project, home] = [join(root, "project"), join(root, "home")];
  mkdirSync(home);
  writeFiles(project, files);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Eval", "-c", "user.email=eval@example.com", ...args], { cwd: project, stdio: "ignore" });
  git("init");
  git("add", ".");
  git("commit", "-m", "Start");
  writeFiles(project, uncommitted);
  if (options.prompt) copyFileSync(resolve(options.prompt), join(home, "system-prompt.md"));

  const before = snapshot(project);
  const flags = Object.entries({ persona, model: options.model, effort: options.effort }).flatMap(([name, value]) => (value ? [`--${name}`, value] : []));
  const child = spawn(process.execPath, [cli, "-p", "--json", "--mode", "auto", ...flags, "--", message], {
    cwd: project,
    env: { ...process.env, MOTH_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
  });
  const [output, errors] = await Promise.all([text(child.stdout), text(child.stderr)]);
  const lines = output.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const result = lines.at(-1);
  const cost: number = result?.usage?.cost ?? 0;
  try {
    if (result?.type !== "result" || result.failed) return { cost, error: errors.trim() || "it did not finish" };
    const last = (lines as Item[]).findLast((item) => item.type === "text");
    const reply = last?.type === "text" ? last.text : "";
    const passes: Outcome["passes"] = (command) => {
      try {
        execFileSync("sh", ["-c", command], { cwd: project, stdio: "ignore", timeout: 20_000 });
        return true;
      } catch {
        return false;
      }
    };
    const problem = grade({ reply, changed: difference(before, snapshot(project)), memories: readMemories(home), passes });
    const style = filler.exec(reply)?.[0] ?? /\p{Extended_Pictographic}/u.exec(reply)?.[0];
    return { cost, reply, problem: problem || (style && `wrote "${style}"`) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const chosen = scenarios.filter(({ name }) => !options.only || options.only.split(",").includes(name));
if (!chosen.length) throw new Error(`No scenario matches. Choose from ${scenarios.map(({ name }) => name).join(", ")}.`);
const queue = Array.from({ length: Number(options.runs) }, () => chosen).flat();
let passed = 0;
let spent = 0;
let errored = 0;
const total = queue.length;

await Promise.all(
  Array.from({ length: parallel }, async () => {
    for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
      const { cost, reply, problem, error } = await runScenario(scenario);
      spent += cost;
      if (error) errored++;
      else if (!problem) passed++;
      const verdict = error ? `error  ${scenario.name}: ${error}` : problem ? `fail   ${scenario.name}: ${problem}\n       Rule: ${scenario.rule}\n       Reply: ${reply?.replaceAll("\n", "\n       ")}` : `pass   ${scenario.name}`;
      console.log(verdict);
    }
  }),
);
console.log(`\n${passed} of ${total} passed${errored ? `, ${errored} did not run` : ""}. Cost $${spent.toFixed(2)}.`);
process.exitCode = passed === total ? 0 : 1;
