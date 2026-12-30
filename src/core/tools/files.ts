import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { diffText } from "../diff.ts";
import { display, expand } from "../paths.ts";
import { defineTool } from "./tool.ts";

const defaultLines = 2000;
const longestLine = 2000;
const largestRead = 200_000;
const largestMedia = 20_000_000;
const imageTypes: Record<string, "image/png" | "image/jpeg" | "image/gif" | "image/webp"> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const pathField = z.string().describe("Path, absolute or relative to the project folder");

async function readMedia(path: string, name: string) {
  const type = imageTypes[extname(path).toLowerCase()];
  if (!type && extname(path).toLowerCase() !== ".pdf") return undefined;
  if ((await stat(path)).size > largestMedia) throw new Error("This file is too large to open.");
  const data = (await readFile(path)).toString("base64");
  const block = type
    ? { type: "image" as const, source: { type: "base64" as const, media_type: type, data } }
    : { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data } };
  return { content: [block], text: `Opened ${name}` };
}

export const read = defineTool({
  name: "read",
  description:
    "Read a file. Returns numbered lines, up to 2000 at a time. Use offset and limit for part of a large file. Also opens images and PDF files.",
  input: z.object({
    path: pathField,
    offset: z.number().int().min(1).optional().describe("First line to read, starting at 1"),
    limit: z.number().int().min(1).optional().describe("Number of lines to read"),
  }),
  parallel: () => true,
  title: ({ path, offset }, cwd) => `Read ${display(expand(path, cwd), cwd)}${offset ? ` from line ${offset}` : ""}`,
  access: ({ path }, cwd) => ({ kind: "read", path: expand(path, cwd) }),
  async run({ path, offset = 1, limit = defaultLines }, { cwd, checkpoints }) {
    const full = expand(path, cwd);
    if (!existsSync(full)) throw new Error(`There is no file at ${full}.`);
    if ((await stat(full)).isDirectory()) throw new Error("This is a folder. Use find to list its files.");
    const media = await readMedia(full, display(full, cwd));
    if (media) return media;
    const raw = await readFile(full);
    if (raw.subarray(0, 8000).includes(0)) throw new Error("This is a binary file and cannot be read as text.");
    const lines = raw.toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    checkpoints.markRead(full);
    if (!lines.length) return "The file is empty.";
    if (offset > lines.length) throw new Error(`The file has only ${lines.length} lines.`);
    const end = Math.min(lines.length, offset - 1 + limit);
    const numbered = lines
      .slice(offset - 1, end)
      .map((line, index) => `${offset + index}\t${line.length > longestLine ? `${line.slice(0, longestLine)}… (line cut)` : line}`)
      .join("\n");
    if (numbered.length > largestRead) throw new Error("That is too much text for one read. Use offset and limit, or search the file.");
    return end < lines.length ? `${numbered}\n\n(Lines ${offset} to ${end} of ${lines.length})` : numbered;
  },
});

export const write = defineTool({
  name: "write",
  description: "Create a file or replace all of its content. Read an existing file first. Prefer edit for a change to part of a file.",
  input: z.object({ path: pathField, content: z.string() }),
  title: ({ path }, cwd) => `Write ${display(expand(path, cwd), cwd)}`,
  access: ({ path }, cwd) => ({ kind: "edit", path: expand(path, cwd) }),
  async run({ path, content }, { cwd, checkpoints }) {
    const full = expand(path, cwd);
    checkpoints.assertFresh(full);
    const before = existsSync(full) ? await readFile(full, "utf8") : "";
    checkpoints.write(full, content);
    return { content: `Wrote ${path}.`, diff: diffText(display(full, cwd), before, content) };
  },
});

function applyEdit(source: string, find: string, replacement: string, all: boolean): string {
  if (find === replacement) throw new Error("The old and new text are the same.");
  const parts = source.split(find);
  if (parts.length === 1) throw new Error("The old text is not in the file. Check spaces and line breaks, or read the file again.");
  if (parts.length > 2 && !all) {
    throw new Error(`The old text appears ${parts.length - 1} times. Include more surrounding lines, or set all to true.`);
  }
  return parts.join(replacement);
}

export const edit = defineTool({
  name: "edit",
  description:
    "Replace exact text in a file you have read. The old text must match the file character for character, without line numbers, and appear once unless all is true.",
  input: z.object({
    path: pathField,
    old: z.string().min(1).describe("Text to replace"),
    new: z.string().describe("Text to put in its place"),
    all: z.boolean().optional().describe("Replace every match"),
  }),
  title: ({ path }, cwd) => `Edit ${display(expand(path, cwd), cwd)}`,
  access: ({ path }, cwd) => ({ kind: "edit", path: expand(path, cwd) }),
  async run({ path, old, new: replacement, all = false }, { cwd, checkpoints }) {
    const full = expand(path, cwd);
    if (!existsSync(full)) throw new Error(`There is no file at ${full}. Use write to create it.`);
    checkpoints.assertFresh(full);
    const before = await readFile(full, "utf8");
    const windows = before.includes("\r\n") && !old.includes("\r\n");
    const fit = (text: string) => (windows ? text.replaceAll("\n", "\r\n") : text);
    const after = applyEdit(before, fit(old), fit(replacement), all);
    checkpoints.write(full, after);
    return { content: `Edited ${path}.`, diff: diffText(display(full, cwd), before, after) };
  },
});
