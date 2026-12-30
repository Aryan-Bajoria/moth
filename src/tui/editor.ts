import { width } from "./style.ts";
import type { Key } from "./keys.ts";

const segments = (text: string) => [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);

/** A multi-line text field with history. */
export class Editor {
  text = "";
  cursor = 0;
  private history: string[] = [];
  private place = 0;
  private draft = "";

  set(text: string) {
    this.text = text;
    this.cursor = text.length;
  }

  insert(text: string) {
    this.text = this.text.slice(0, this.cursor) + text + this.text.slice(this.cursor);
    this.cursor += text.length;
  }

  /** Replaces the text between a position and the cursor. */
  complete(from: number, text: string) {
    this.text = this.text.slice(0, from) + text + this.text.slice(this.cursor);
    this.cursor = from + text.length;
  }

  take(): string {
    const { text } = this;
    if (text.trim() && this.history.at(-1) !== text) this.history.push(text);
    this.place = this.history.length;
    this.set("");
    return text;
  }

  private remove(from: number, to: number) {
    this.text = this.text.slice(0, from) + this.text.slice(to);
    this.cursor = from;
  }

  private before = () => this.text.slice(0, this.cursor);
  private after = () => this.text.slice(this.cursor);
  private lineStart = () => this.before().lastIndexOf("\n") + 1;
  private lineEnd = () => {
    const end = this.text.indexOf("\n", this.cursor);
    return end < 0 ? this.text.length : end;
  };
  private wordLeft = () => this.before().replace(/\S+\s*$|\s+$/, "").length;
  private wordRight = () => this.cursor + (/^\s*\S+|^\s+/.exec(this.after())?.[0].length ?? 0);

  private browse(step: -1 | 1) {
    const next = this.place + step;
    if (next < 0 || next > this.history.length) return;
    if (this.place === this.history.length) this.draft = this.text;
    this.place = next;
    this.set(this.history[next] ?? this.draft);
  }

  private vertical(step: -1 | 1) {
    const start = this.lineStart();
    const column = this.cursor - start;
    const target = step < 0 ? this.text.lastIndexOf("\n", start - 2) + 1 : this.lineEnd() + 1;
    if ((step < 0 && start === 0) || target > this.text.length) return this.browse(step);
    const end = this.text.indexOf("\n", target);
    this.cursor = Math.min(target + column, end < 0 ? this.text.length : end);
  }

  /** Returns false for keys the editor has no use for. */
  handle({ name, text }: Key): boolean {
    switch (name) {
      case "text":
      case "paste":
        this.insert(text);
        break;
      case "newline":
        this.insert("\n");
        break;
      case "backspace":
        if (this.cursor) this.remove(this.cursor - segments(this.before()).at(-1)!.length, this.cursor);
        break;
      case "delete":
        this.remove(this.cursor, this.cursor + (segments(this.after())[0]?.length ?? 0));
        break;
      case "left":
        this.cursor -= segments(this.before()).at(-1)?.length ?? 0;
        break;
      case "right":
        this.cursor += segments(this.after())[0]?.length ?? 0;
        break;
      case "up":
        this.vertical(-1);
        break;
      case "down":
        this.vertical(1);
        break;
      case "home":
      case "ctrl+a":
        this.cursor = this.lineStart();
        break;
      case "end":
      case "ctrl+e":
        this.cursor = this.lineEnd();
        break;
      case "alt+b":
        this.cursor = this.wordLeft();
        break;
      case "alt+f":
        this.cursor = this.wordRight();
        break;
      case "ctrl+w":
        this.remove(this.wordLeft(), this.cursor);
        break;
      case "ctrl+u":
        this.remove(this.lineStart(), this.cursor);
        break;
      case "ctrl+k":
        this.remove(this.cursor, this.lineEnd());
        break;
      default:
        return false;
    }
    return true;
  }

  /** Wraps the text to a width and finds the cursor in the result. */
  layout(columns: number, maxRows: number): { lines: string[]; row: number; column: number } {
    const lines = [""];
    let used = 0;
    let index = 0;
    let row = 0;
    let column = 0;
    const mark = () => {
      if (index === this.cursor) [row, column] = [lines.length - 1, used];
    };
    for (const segment of segments(this.text)) {
      mark();
      index += segment.length;
      if (segment === "\n") {
        lines.push("");
        used = 0;
        continue;
      }
      const size = segment === "\t" ? 2 : width(segment);
      if (used + size > columns) {
        lines.push("");
        used = 0;
      }
      lines[lines.length - 1] += segment === "\t" ? "  " : segment;
      used += size;
    }
    mark();
    const top = Math.max(0, row - maxRows + 1);
    return { lines: lines.slice(top, top + maxRows), row: row - top, column };
  }
}
