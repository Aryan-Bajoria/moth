import "./setup.ts";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide, ruleForCommand } from "../src/core/permissions.ts";
import type { Access } from "../src/core/tools/tool.ts";
import type { Mode } from "../src/shared/types.ts";
import { tempFolder } from "./setup.ts";

const cwd = tempFolder("project");
mkdirSync(join(cwd, ".git"));
symlinkSync("/etc", join(cwd, "link"));

const check = (tool: string, access: Access, options: { mode?: Mode; allow?: string[]; deny?: string[] } = {}) =>
  decide({ tool, access, cwd, mode: "ask", allow: [], deny: [], ...options }).kind;
const run = (command: string, options = {}) => check("bash", { kind: "run", command }, options);
const edit = (path: string, options = {}) => check("edit", { kind: "edit", path: join(cwd, path) }, options);
const read = (path: string, options = {}) => check("read", { kind: "read", path: join(cwd, path) }, options);

test("commands that only read run without asking", () => {
  for (const command of ["git status", "ls -la && git diff HEAD", "git log --oneline | wc -l", "node --version"]) assert.equal(run(command), "allow", command);
});

test("a read-only command cannot smuggle in another one", () => {
  const commands = [
    "git status; rm -rf x",
    "git status & rm x",
    "ls $(touch x)",
    "ls `touch x`",
    "git log > file",
    "git diff --output=x",
    "git diff --ext-diff",
    "git diff --no-index /etc/passwd x",
    "git branch -D main",
    "ls\ntouch x",
    "lsof",
    "git -c core.pager=x log",
    "date -s 2020-01-01",
  ];
  for (const command of commands) assert.equal(run(command), "ask", command);
});

test("prefix rules match whole words and one command at a time", () => {
  const allow = ["bash(npm test *)"];
  assert.equal(run("npm test", { allow }), "allow");
  assert.equal(run("npm test -- --watch", { allow }), "allow");
  assert.equal(run("npm test && git status", { allow }), "allow");
  for (const command of ["npm testify", "npm test; rm x", "npm test && rm x", "npm test $(rm x)", "npm test > x"]) assert.equal(run(command, { allow }), "ask", command);
});

test("suggested rules never cover a program that can run anything", () => {
  assert.equal(ruleForCommand("npm run build"), "bash(npm run build *)");
  assert.equal(ruleForCommand("cargo test --all"), "bash(cargo test *)");
  for (const command of ["python3 x.py", "rm -rf dist", "bash -c ls", "npx thing", "git add a && rm b", "git -C x status"]) assert.equal(ruleForCommand(command), `bash(${command})`);
});

test("deny rules win in every mode and inside longer commands", () => {
  const deny = ["bash(git push *)", "read(.env*)"];
  for (const command of ["git push", "cd x && git push --force", "echo $(git push)"]) assert.equal(run(command, { deny, mode: "auto" }), "deny", command);
  assert.equal(read(".env.local", { deny, mode: "auto" }), "deny");
  assert.equal(run("git pushy", { deny, mode: "auto" }), "allow");
});

test("reading is free inside the project and asked about outside it", () => {
  assert.equal(read("src/a.ts"), "allow");
  assert.equal(read("../other"), "ask");
  assert.equal(read("link/passwd"), "ask");
});

test("accepting edits covers project files but not guarded ones", () => {
  assert.equal(edit("a.ts"), "ask");
  assert.equal(edit("a.ts", { mode: "edit" }), "allow");
  for (const path of ["../a.ts", "link/hosts", ".git/hooks/pre-commit", ".moth/settings.json", ".env"]) {
    assert.equal(edit(path, { mode: "edit" }), "ask", path);
    assert.equal(edit(path, { allow: ["edit"] }), "ask", path);
  }
});

test("plan mode denies changes and still allows reading", () => {
  assert.equal(edit("a.ts", { mode: "plan" }), "deny");
  assert.equal(run("npm test", { mode: "plan", allow: ["bash(npm test *)"] }), "deny");
  assert.equal(run("git status", { mode: "plan" }), "allow");
  assert.equal(check("mcp__x__y", { kind: "external", detail: "" }, { mode: "plan" }), "deny");
});
