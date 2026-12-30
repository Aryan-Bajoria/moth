import { structuredPatch } from "diff";
import type { FileDiff } from "../shared/types.ts";

const largest = 2_000_000;

export function diffText(path: string, before: string, after: string): FileDiff {
  const tooLarge = before.length + after.length > largest;
  const patch = tooLarge ? undefined : structuredPatch(path, path, before, after, "", "", { context: 3, timeout: 2000 });
  const hunks = (patch?.hunks ?? []).map(({ oldStart, newStart, lines }) => ({
    oldStart,
    newStart,
    lines: lines.filter((line) => !line.startsWith("\\")),
  }));
  const count = (sign: string) => hunks.reduce((sum, { lines }) => sum + lines.filter((line) => line.startsWith(sign)).length, 0);
  return { path, added: count("+"), removed: count("-"), hunks };
}
