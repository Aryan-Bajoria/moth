import "./setup.ts";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Checkpoints } from "../src/core/checkpoints.ts";
import { edit, read, write } from "../src/core/tools/files.ts";
import { find, globToRegExp, search } from "../src/core/tools/search.ts";
import { Shells, bash, bashOutput } from "../src/core/tools/shell.ts";
import type { Tool, ToolContext, ToolResult } from "../src/core/tools/tool.ts";
import { tempFolder } from "./setup.ts";

function workspace() {
  const cwd = tempFolder("tools");
  const context = { cwd, signal: new AbortController().signal, checkpoints: new Checkpoints(cwd, [], () => {}), shells: new Shells(), output() {} } as unknown as ToolContext;
  const use = async (tool: Tool, input: object): Promise<ToolResult> => {
    const result = await tool.run(tool.parse(input), context);
    return typeof result === "string" ? { content: result } : result;
  };
  return { cwd, use, context };
}

test("edit needs a fresh read, one match, and keeps line endings and file mode", async () => {
  const { cwd, use } = workspace();
  const file = join(cwd, "run.sh");
  writeFileSync(file, "a\r\nb\r\na\r\n");
  chmodSync(file, 0o755);
  await assert.rejects(use(edit, { path: "run.sh", old: "b", new: "c" }), /Read this file/);
  await use(read, { path: "run.sh" });
  await assert.rejects(use(edit, { path: "run.sh", old: "a", new: "c" }), /appears 2 times/);
  await use(edit, { path: "run.sh", old: "a\nb", new: "$& x\nb" });
  assert.equal(readFileSync(file, "utf8"), "$& x\r\nb\r\na\r\n");
  assert.equal(statSync(file).mode & 0o777, 0o755);
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  await assert.rejects(use(write, { path: "run.sh", content: "" }), /changed on disk/);
});

test("undo leaves a file alone when someone changed it afterwards", async () => {
  const { cwd, use, context } = workspace();
  await use(write, { path: "a", content: "1" });
  await use(write, { path: "b", content: "1" });
  writeFileSync(join(cwd, "b"), "mine");
  assert.deepEqual(context.checkpoints.undo(), { turn: 0, restored: ["a"], skipped: ["b"] });
  assert.equal(readFileSync(join(cwd, "b"), "utf8"), "mine");
});

test("find and search locate files and text", async () => {
  const { cwd, use } = workspace();
  await use(write, { path: "src/one.ts", content: "const needle = 1;\n" });
  await use(write, { path: "two.md", content: "Needle\n" });
  assert.equal((await use(find, { pattern: "*.ts" })).content, join("src", "one.ts"));
  assert.match((await use(search, { pattern: "needle" })).content as string, /^src\/one\.ts:1:const needle/);
  assert.equal((await use(search, { pattern: "needle", ignoreCase: true })).title, "Search for needle, 2 matches");
  assert.equal((await use(search, { pattern: "--files" })).content, "No matches.");
  assert.ok(cwd);
});

test("globs", () => {
  assert.ok(globToRegExp("*.ts").test("a/b/c.ts"));
  assert.ok(globToRegExp("src/**/*.{ts,tsx}").test("src/a.tsx"));
  assert.ok(!globToRegExp("src/*.ts").test("src/a/b.ts"));
  assert.ok(!globToRegExp("a.ts").test("abts"));
});

test("bash reports failures, times out with its children, and saves long output", async () => {
  const { use } = workspace();
  const failed = await use(bash, { command: "echo oops >&2; exit 3" });
  assert.ok(failed.failed);
  assert.match(failed.content as string, /oops[\s\S]*exit code 3/);
  const started = Date.now();
  assert.match((await use(bash, { command: "sleep 20 | cat", timeout: 1 })).content as string, /Stopped after 1 seconds/);
  assert.ok(Date.now() - started < 5000);
  const long = (await use(bash, { command: "seq 1 20000" })).content as string;
  const path = /Full output: (.*)\)/.exec(long)![1]!;
  assert.ok(long.length < 32_000);
  assert.match(readFileSync(path, "utf8"), /^10000$/m);
});

test("background commands can be read and stopped", async () => {
  const { use } = workspace();
  assert.match((await use(bash, { command: "echo up; sleep 30", background: true })).content as string, /shell-1 is running\.\nup/);
  assert.match((await use(bashOutput, { id: "shell-1", stop: true })).content as string, /finished with stopped by SIGTERM/);
});

test("bad input is explained", () => {
  assert.throws(() => read.parse({ path: 3 }), /does not fit this tool/);
});
