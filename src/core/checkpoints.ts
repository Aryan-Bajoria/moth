import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import type { FileDiff } from "../shared/types.ts";
import { diffText } from "./diff.ts";
import { writeText } from "./files.ts";
import { display } from "./paths.ts";

export interface Checkpoint {
  turn: number;
  path: string;
  /** Undefined when the file did not exist. */
  before?: string;
  after: string;
}

const current = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

/** Tracks what the agent has read and written, for stale-edit checks, undo and the changes view. */
export class Checkpoints {
  private readonly seen = new Map<string, number>();
  private readonly cwd: string;
  private readonly log: (entry: Checkpoint) => void;
  private entries: Checkpoint[];
  turn = 0;

  constructor(cwd: string, entries: Checkpoint[], log: (entry: Checkpoint) => void) {
    this.cwd = cwd;
    this.entries = entries;
    this.log = log;
  }

  markRead(path: string) {
    this.seen.set(path, statSync(path).mtimeMs);
  }

  /** Throws unless the agent has seen the version of the file that is on disk. */
  assertFresh(path: string) {
    if (!existsSync(path)) return;
    const seen = this.seen.get(path);
    if (seen === undefined) throw new Error("Read this file before changing it.");
    if (seen !== statSync(path).mtimeMs) throw new Error("This file changed on disk since you read it. Read it again first.");
  }

  write(path: string, after: string) {
    const before = current(path);
    writeText(path, after, before === undefined ? 0o644 : statSync(path).mode & 0o777);
    this.markRead(path);
    const entry: Checkpoint = { turn: this.turn, path, after, ...(before === undefined ? {} : { before }) };
    this.entries.push(entry);
    this.log(entry);
  }

  /** Net change per file since the chat began, compared with what is on disk now. */
  changes(): FileDiff[] {
    const first = new Map<string, Checkpoint>();
    for (const entry of this.entries) if (!first.has(entry.path)) first.set(entry.path, entry);
    return [...first.values()]
      .map(({ path, before }) => diffText(display(path, this.cwd), before ?? "", current(path) ?? ""))
      .filter(({ hunks }) => hunks.length);
  }

  /** Restores files from the latest turn that changed any. Files edited since then are left alone. */
  undo(): { turn?: number; restored: string[]; skipped: string[] } {
    const turn = this.entries.at(-1)?.turn;
    const undone = this.entries.filter((entry) => entry.turn === turn);
    const restored: string[] = [];
    const skipped: string[] = [];
    for (const path of new Set(undone.map((entry) => entry.path))) {
      const edits = undone.filter((entry) => entry.path === path);
      const name = display(path, this.cwd);
      if (current(path) !== edits.at(-1)!.after) {
        skipped.push(name);
        continue;
      }
      const { before } = edits[0]!;
      if (before === undefined) rmSync(path);
      else writeText(path, before, statSync(path).mode & 0o777);
      this.seen.delete(path);
      restored.push(name);
    }
    this.entries = this.entries.filter((entry) => entry.turn !== turn);
    return { turn, restored, skipped };
  }
}
