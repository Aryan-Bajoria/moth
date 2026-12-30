import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const home = process.env.MOTH_HOME ?? join(homedir(), ".moth");
export const inHome = (...parts: string[]) => join(home, ...parts);

const findAssets = () => {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "assets", "system-prompt.md"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("The assets folder is missing from this install.");
    dir = parent;
  }
  return join(dir, "assets");
};
export const assets = findAssets();

/** Short, readable and unique folder name for a project path. */
export const projectSlug = (cwd: string) =>
  `${basename(cwd) || "root"}-${createHash("sha256").update(cwd).digest("hex").slice(0, 8)}`;

export function expand(path: string, cwd: string): string {
  const full = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
  return isAbsolute(full) ? resolve(full) : resolve(cwd, full);
}

/** Resolves symlinks in the part of the path that exists, so a link cannot escape a folder check. */
export function realPath(path: string): string {
  const missing: string[] = [];
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    missing.unshift(basename(current));
    current = parent;
  }
  return join(realpathSync(current), ...missing);
}

export function isInside(path: string, folder: string): boolean {
  const rel = relative(realPath(folder), realPath(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export const display = (path: string, cwd: string) => {
  const rel = relative(cwd, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path.replace(homedir(), "~");
};
