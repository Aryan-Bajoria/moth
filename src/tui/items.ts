import type { FileDiff, Item, Todo, ToolItem } from "../shared/types.ts";
import { duration } from "../shared/format.ts";
import { renderMarkdown } from "./markdown.ts";
import { bold, clean, cut, gray, green, purple, wrapText } from "./style.ts";

const shownDiffLines = 24;
const shownNoteLines = 4;
const outputTail = { done: 3, failed: 6, running: 5 };

export function diffLines({ hunks }: FileDiff, columns: number, limit = Infinity): string[] {
  const lines = hunks.flatMap(({ oldStart, newStart, lines: changes }, index) => {
    let before = oldStart;
    let after = newStart;
    const rows = changes.map((line) => {
      const sign = line[0];
      const number = sign === "-" ? before : after;
      if (sign !== "+") before++;
      if (sign !== "-") after++;
      const text = cut(`${String(number).padStart(4)} ${sign} ${clean(line.slice(1))}`, columns);
      return sign === "+" ? green(text) : sign === "-" ? purple(text) : gray(text);
    });
    return index ? [gray("   …"), ...rows] : rows;
  });
  return lines.length > limit ? [...lines.slice(0, limit), gray(`     … ${lines.length - limit} more lines`)] : lines;
}

export const todoLines = (todos: Todo[], columns: number) =>
  todos.map(({ text, status }) => {
    const label = cut(clean(text), columns - 4);
    if (status === "done") return `  ${green("●")} ${gray(label)}`;
    return status === "active" ? `  ${purple("◐")} ${bold(label)}` : `  ${gray("○")} ${label}`;
  });

const quietTools = new Set(["read", "find", "search", "skill", "bash_output", "web_search", "web_fetch", "plan", "memory"]);

function toolBody(item: ToolItem, columns: number, full: boolean): string[] {
  if (item.diff) return diffLines(item.diff, columns - 4, full ? Infinity : shownDiffLines).map((line) => `    ${line}`);
  const lines = clean(item.text).trimEnd().split("\n").filter((line) => line || full);
  if (!lines[0] && lines.length <= 1) return [];
  if (full) return lines.flatMap((line) => wrapText(gray(line), columns, "    "));
  if (item.name === "propose_plan") return renderMarkdown(item.text, columns - 4).map((line) => `    ${line}`);
  if (item.name === "task" && item.status === "done") return [];
  if (quietTools.has(item.name) && item.status !== "failed") return [];
  const shown = lines.slice(-outputTail[item.status]);
  const hidden = lines.length - shown.length;
  return [...(hidden ? [gray(`    … ${hidden} earlier lines`)] : []), ...shown.map((line) => gray(`    ${cut(line, columns - 4)}`))];
}

export function toolLines(item: ToolItem, columns: number, full = false): string[] {
  const mark = { running: gray("○"), done: green("●"), failed: purple("●") }[item.status];
  const { diff, ms = 0, status, children = [] } = item;
  const facts = [
    diff ? `${green(`+${diff.added}`)} ${purple(`−${diff.removed}`)}` : "",
    status === "failed" ? purple("failed") : "",
    ms >= 1000 ? gray(duration(ms)) : "",
  ].filter(Boolean);
  const head = `  ${mark} ${cut(clean(item.title).replaceAll("\n", " "), columns - 24)}  ${facts.join("  ")}`.trimEnd();
  const steps = children.filter((child) => child.type === "tool");
  const inner = status === "running" ? steps.slice(-3).map((step) => gray(`    ${cut(clean(step.title), columns - 6)}`)) : steps.length ? [gray(`    ${steps.length} ${steps.length === 1 ? "step" : "steps"}`)] : [];
  return [head, ...inner, ...toolBody(item, columns, full)];
}

const spaced = new Set(["user", "text", "note"]);

/** Lines for one item. Neighboring tool calls stay together and everything else gets room. */
export function itemLines(item: Item, previous: Item | undefined, columns: number): string[] {
  const gap = spaced.has(item.type) || (previous && previous.type !== item.type) ? [""] : [];
  switch (item.type) {
    case "user": {
      const images = item.images ? gray(` (${item.images} ${item.images === 1 ? "image" : "images"})`) : "";
      const lines = wrapText(bold(clean(item.text)) + images, columns - 2);
      return [...gap, ...lines.map((line, index) => `${index ? " " : purple("›")} ${line}`)];
    }
    case "text":
      return [...gap, ...renderMarkdown(item.text, columns - 4).map((line) => (line ? `  ${line}` : ""))];
    case "note": {
      const lines = wrapText(clean(item.text).trim(), columns - 4);
      const shown = lines.slice(0, shownNoteLines);
      if (lines.length > shown.length) shown.push("…");
      return [...gap, ...shown.map((line) => gray(`  ${line}`))];
    }
    case "notice":
      if (item.tone) return [...gap, ...wrapText(clean(item.text), columns, "  ").map(purple)];
      return [...gap, ...renderMarkdown(item.text, columns - 4).map((line) => (line ? `  ${line}` : ""))];
    case "tool":
      return [...gap, ...toolLines(item, columns)];
  }
}
