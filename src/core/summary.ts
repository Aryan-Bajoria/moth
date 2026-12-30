import { createHash } from "node:crypto";
import { clip } from "../shared/format.ts";
import { complete } from "./client.ts";
import { readJson, writeJson } from "./files.ts";

export interface SummarySource {
  file: string;
  /** One entry per line or block, most important first. */
  entries: string[];
  instructions: string;
}

export interface Summary {
  text: string;
  /** False while the text is a plain cut-down of the entries, waiting for a written summary. */
  written: boolean;
}

const fallbackLength = 1500;
const pending = new Map<string, Promise<void>>();
const hash = (entries: string[]) => createHash("sha256").update(entries.join("\n")).digest("hex");

function shorten(entries: string[]): string {
  const kept: string[] = [];
  let length = 0;
  for (const entry of entries) {
    const line = clip(entry, 300);
    if ((length += line.length) > fallbackLength) break;
    kept.push(line);
  }
  return kept.join("\n");
}

/**
 * Returns the written summary only while it matches its entries. After any change the reader
 * gets a cut-down of the current entries, so something deleted never lingers in an old summary.
 */
export function readSummary({ file, entries }: SummarySource): Summary {
  if (!entries.length) return { text: "", written: true };
  const saved = readJson<{ hash?: string; text?: string }>(file, {});
  return saved.hash === hash(entries) && saved.text
    ? { text: saved.text, written: true }
    : { text: shorten(entries), written: false };
}

export function refreshSummary(source: SummarySource, model: string): Promise<void> {
  if (readSummary(source).written) return Promise.resolve();
  const running = pending.get(source.file);
  if (running) return running;
  const job = complete(model, source.instructions, source.entries.join("\n"))
    .then((text) => writeJson(source.file, { hash: hash(source.entries), text }))
    .finally(() => pending.delete(source.file));
  pending.set(source.file, job);
  return job;
}
