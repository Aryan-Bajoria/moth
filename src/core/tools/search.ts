import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { display, expand } from "../paths.ts";
import { defineTool } from "./tool.ts";

const run = promisify(execFile);
const options = { maxBuffer: 50_000_000, encoding: "utf8" as const };
const maxResults = 200;
const skipped = new Set([".git", "node_modules"]);

/** Runs a program and returns its lines, or undefined when it is not installed or does not apply. */
async function lines(program: string, args: string[], cwd: string, signal: AbortSignal): Promise<string[] | undefined> {
  try {
    const { stdout } = await run(program, args, { ...options, cwd, signal });
    return stdout.split(/\r?\n/).filter(Boolean);
  } catch (error) {
    signal.throwIfAborted();
    const { code, stderr } = error as { code?: string | number; stderr?: string };
    if (code === 1) return [];
    if (code === 2 && stderr) throw new Error(stderr.trim());
    return undefined;
  }
}

async function* walk(folder: string): AsyncGenerator<string> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (skipped.has(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

/** Project files relative to `root`, leaving out what git ignores where a tool can tell. */
export async function listFiles(root: string, signal: AbortSignal): Promise<string[]> {
  const known =
    (await lines("rg", ["--files", "--hidden", "--glob", "!.git"], root, signal)) ??
    (await lines("git", ["ls-files", "--cached", "--others", "--exclude-standard"], root, signal));
  return (known ?? (await Array.fromAsync(walk(root), (path) => relative(root, path)))).map((path) => path.split(sep).join("/"));
}

/** Supports `*`, `**`, `?` and `{a,b}`. A pattern without a slash matches names at any depth. */
export function globToRegExp(glob: string): RegExp {
  const pattern = glob.includes("/") ? glob.replace(/^\.?\//, "") : `**/${glob}`;
  let depth = 0;
  const source = pattern.replace(/\*\*\/|\*\*|\*|\?|\{|\}|,|[.+^$()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    if (token === "{") return depth++, "(?:";
    if (token === "}" && depth) return depth--, ")";
    if (token === "," && depth) return "|";
    return token === "," ? "," : `\\${token}`;
  });
  return new RegExp(`^${source}$`);
}

const folderField = z.string().optional().describe("Folder or file to look in. Defaults to the project folder");
const limited = (found: string[], none: string) => {
  if (!found.length) return none;
  const extra = found.length - maxResults;
  return found.slice(0, maxResults).join("\n") + (extra > 0 ? `\n\n(${extra} more. Narrow the search to see them.)` : "");
};
const countTitle = (title: string, count: number) => `${title}, ${count === 1 ? "1 match" : `${count} matches`}`;

export const find = defineTool({
  name: "find",
  description: "Find files by name with a glob such as **/*.ts or README*. Newest files come first. Skips files that git ignores.",
  input: z.object({ pattern: z.string(), path: folderField }),
  parallel: () => true,
  title: ({ pattern }) => `Find ${pattern}`,
  access: ({ path = "." }, cwd) => ({ kind: "read", path: expand(path, cwd) }),
  async run({ pattern, path = "." }, { cwd, signal }) {
    const root = expand(path, cwd);
    const matcher = globToRegExp(pattern);
    const found = (await listFiles(root, signal)).filter((file) => matcher.test(file));
    const dated = await Promise.all(
      found.slice(0, 5000).map(async (file) => ({ file, time: await stat(join(root, file)).then((s) => s.mtimeMs, () => 0) })),
    );
    dated.sort((a, b) => b.time - a.time);
    const paths = dated.map(({ file }) => display(join(root, file), cwd));
    return { content: limited(paths, "No files match."), title: countTitle(`Find ${pattern}`, paths.length) };
  },
});

async function searchWithoutRipgrep(root: string, pattern: string, glob: string | undefined, ignoreCase: boolean, signal: AbortSignal) {
  const expression = new RegExp(pattern, ignoreCase ? "i" : "");
  const matcher = glob ? globToRegExp(glob) : undefined;
  const single = (await stat(root)).isFile();
  const files = single ? [""] : (await listFiles(root, signal)).filter((file) => matcher?.test(file) ?? true);
  const found: string[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    const path = single ? root : join(root, file);
    const text = await readFile(path, "utf8").catch(() => "");
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, index) => {
      if (expression.test(line)) found.push(`${path}:${index + 1}:${line.slice(0, 300)}`);
    });
    if (found.length > maxResults * 5) break;
  }
  return found;
}

export const search = defineTool({
  name: "search",
  description:
    "Search file contents with a regular expression. Returns path:line:text for each match. Use glob to limit file names, such as *.py. Skips files that git ignores.",
  input: z.object({
    pattern: z.string(),
    path: folderField,
    glob: z.string().optional(),
    ignoreCase: z.boolean().optional(),
    context: z.number().int().min(0).max(10).optional().describe("Lines to show around each match"),
  }),
  parallel: () => true,
  title: ({ pattern }) => `Search for ${pattern}`,
  access: ({ path = "." }, cwd) => ({ kind: "read", path: expand(path, cwd) }),
  async run({ pattern, path = ".", glob, ignoreCase = false, context = 0 }, { cwd, signal }) {
    const root = expand(path, cwd);
    if (!existsSync(root)) throw new Error(`There is nothing at ${root}.`);
    const args = ["--line-number", "--with-filename", "--no-heading", "--color=never", "--hidden", "--glob=!.git", "--max-columns=300", "--max-columns-preview", "--sort=path"];
    if (ignoreCase) args.push("--ignore-case");
    if (context) args.push(`--context=${context}`);
    if (glob) args.push(`--glob=${glob}`);
    const found =
      (await lines("rg", [...args, "--regexp", pattern, "--", root], cwd, signal)) ??
      (await searchWithoutRipgrep(root, pattern, glob, ignoreCase, signal));
    const matches = found.map((line) => (line.startsWith(cwd + sep) ? line.slice(cwd.length + 1) : line));
    return { content: limited(matches, "No matches."), title: context ? undefined : countTitle(`Search for ${pattern}`, matches.length) };
  },
});
