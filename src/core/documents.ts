import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export interface Document {
  id: string;
  path: string;
  meta: Record<string, string>;
  body: string;
}

/** Reads `key: value` front matter, including `>-` and `|` block values. */
export function parseDocument(text: string): Pick<Document, "meta" | "body"> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text.trim() };
  const meta: Record<string, string> = {};
  let key = "";
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1]!;
      meta[key] = /^[>|][-+]?$/.test(pair[2]!) ? "" : pair[2]!.replace(/^(["'])(.*)\1$/, "$2");
    } else if (key && /^\s+\S/.test(line)) {
      meta[key] = `${meta[key]} ${line.trim()}`.trim();
    }
  }
  return { meta, body: text.slice(match[0].length).trim() };
}

export const formatDocument = (meta: Record<string, string>, body: string) =>
  `---\n${Object.entries(meta)
    .map(([key, value]) => `${key}: ${value.replace(/\s*\n\s*/g, " ")}`)
    .join("\n")}\n---\n\n${body.trim()}\n`;

/** Loads `<name>.md` files and `<name>/SKILL.md` folders. */
export function loadDocuments(folder: string): Document[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .flatMap((entry) => {
      const direct = join(folder, entry);
      const path = statSync(direct).isDirectory() ? join(direct, "SKILL.md") : direct;
      if (!path.endsWith(".md") || !existsSync(path)) return [];
      return [{ id: basename(entry, ".md"), path, ...parseDocument(readFileSync(path, "utf8")) }];
    });
}
