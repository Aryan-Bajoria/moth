import { type Token, type Tokens, lexer } from "marked";
import { type Tone, highlight } from "../shared/highlight.ts";
import { bold, clean, gray, italic, strike, underline, width, wrapText } from "./style.ts";

const same = (text: string) => text;
const toneStyles: Record<Tone, (text: string) => string> = { plain: same, dim: gray, strong: bold, soft: italic };

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const decode = (text: string) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => entities[entity]!);

const inline = (tokens: Token[] = []): string =>
  tokens
    .map((token) => {
      switch (token.type) {
        case "strong":
          return bold(inline(token.tokens));
        case "em":
          return italic(inline(token.tokens));
        case "del":
          return strike(inline(token.tokens));
        case "codespan":
          return bold(decode(token.text));
        case "br":
          return "\n";
        case "link": {
          const label = inline(token.tokens);
          return token.href === token.text ? underline(label) : `${underline(label)} ${gray(`(${token.href})`)}`;
        }
        default:
          return "tokens" in token && token.tokens ? inline(token.tokens) : decode("text" in token ? token.text : token.raw);
      }
    })
    .join("");

const codeLines = (code: string, language = "") =>
  highlight(code, language)
    .map(({ text, tone }) => text.split("\n").map(toneStyles[tone]).join("\n"))
    .join("")
    .split("\n");

function table({ header, rows, align }: Tokens.Table, columns: number): string[] {
  const cells = [header, ...rows].map((row) => row.map((cell) => inline(cell.tokens)));
  const widths = header.map((_, index) => Math.max(...cells.map((row) => width(row[index] ?? ""))));
  if (widths.reduce((sum, value) => sum + value + 3, 0) > columns) {
    return cells.slice(1).flatMap((row) => [...row.flatMap((cell, index) => wrapText(`${gray(`${cells[0]![index]}:`)} ${cell}`, columns)), ""]);
  }
  const line = (row: string[]) =>
    row
      .map((cell, index) => {
        const space = " ".repeat(widths[index]! - width(cell));
        return align[index] === "right" ? space + cell : cell + space;
      })
      .join("   ");
  return [bold(line(cells[0]!)), ...cells.slice(1).map(line)];
}

function list({ items, ordered, start }: Tokens.List, columns: number): string[] {
  return items.flatMap((item, index) => {
    const mark = ordered ? `${Number(start || 1) + index}. ` : item.task ? (item.checked ? "● " : "○ ") : "• ";
    const lines = blocks(item.tokens, columns - mark.length, !item.loose);
    return lines.map((line, row) => (row ? " ".repeat(mark.length) : gray(mark)) + line);
  });
}

function block(token: Token, columns: number): string[] {
  switch (token.type) {
    case "space":
    case "checkbox":
      return [];
    case "heading":
      return wrapText(bold(inline(token.tokens)), columns);
    case "code":
      return codeLines(token.text, token.lang).flatMap((line) => wrapText(line, columns, "  "));
    case "blockquote":
      return blocks(token.tokens ?? [], columns - 2).map((line) => `${gray("│")} ${line}`);
    case "list":
      return list(token as Tokens.List, columns);
    case "table":
      return table(token as Tokens.Table, columns);
    case "hr":
      return [gray("───")];
    default:
      return wrapText("tokens" in token && token.tokens ? inline(token.tokens) : decode("text" in token ? token.text : token.raw), columns);
  }
}

const blocks = (tokens: Token[], columns: number, tight = false): string[] =>
  tokens
    .map((token) => block(token, columns))
    .filter((lines) => lines.length)
    .flatMap((lines, index) => (index && !tight ? ["", ...lines] : lines));

export const renderMarkdown = (text: string, columns: number) => blocks(lexer(clean(text)), columns);
