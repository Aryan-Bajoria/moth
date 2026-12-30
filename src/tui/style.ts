import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import { palette } from "../shared/mascot.ts";

const plain = Boolean(process.env.NO_COLOR);
const wrap = (open: string, close: string) => (text: string) => (plain || !text ? text : `\x1b[${open}m${text}\x1b[${close}m`);
const color = (hex: string) => {
  const value = parseInt(hex.slice(1), 16);
  return wrap(`38;2;${value >> 16};${(value >> 8) & 255};${value & 255}`, "39");
};

export const bold = wrap("1", "22");
export const italic = wrap("3", "23");
export const strike = wrap("9", "29");
export const underline = wrap("4", "24");
export const gray = color("#8a8a8a");
export const green = color(palette.g!);
export const purple = color(palette.p!);

export const width = stringWidth;

export const wrapText = (text: string, columns: number, indent = "") =>
  text.split("\n").flatMap((source) =>
    wrapAnsi(source, Math.max(10, columns - indent.length), { hard: true, trim: false })
      .split("\n")
      .map((line, index) => indent + (index ? line.replace(/^((?:\x1b\[[\d;]*m)*) /, "$1") : line)),
  );

/** Cuts a line that holds no escape codes to a number of columns. */
export function cut(text: string, columns: number): string {
  if (width(text) <= columns) return text;
  let result = "";
  let used = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    used += width(segment);
    if (used >= columns) break;
    result += segment;
  }
  return `${result}…`;
}

/** Removes control codes from text that comes from files, commands or the model. */
export const clean = (text: string) => text.replace(/\x1b\[[\d;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, "").replaceAll("\t", "  ");
