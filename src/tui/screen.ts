interface Frame {
  lines: string[];
  cursor?: { row: number; column: number };
}

const syncStart = "\x1b[?2026h";
const syncEnd = "\x1b[?2026l";

/**
 * Finished output goes into the terminal's own scrollback. Only the frame at the bottom is
 * redrawn, and only from the first line that changed.
 */
export class Screen {
  private lines: string[] = [];
  private row = 0;
  private cursor = "";

  private moveTo(row: number): string {
    const distance = row - this.row;
    this.row = row;
    return `\r${distance < 0 ? `\x1b[${-distance}A` : distance > 0 ? `\x1b[${distance}B` : ""}`;
  }

  draw(finished: string[], { lines, cursor }: Frame) {
    const key = cursor ? `${cursor.row}:${cursor.column}` : "";
    let first = 0;
    if (!finished.length) {
      while (first < lines.length && first < this.lines.length && lines[first] === this.lines[first]) first++;
      if (first === lines.length && lines.length === this.lines.length && key === this.cursor) return;
    }
    let output = `${syncStart}\x1b[?25l`;
    if (finished.length || first < Math.max(lines.length, this.lines.length)) {
      const appending = first > 0 && first === this.lines.length;
      output += appending ? `${this.moveTo(first - 1)}\r\n` : `${this.moveTo(first)}\x1b[J`;
      for (const line of finished) output += `${line}\r\n`;
      output += lines.slice(first).join("\r\n");
      this.row = first < lines.length ? lines.length - 1 : first;
    }
    if (cursor) output += `${this.moveTo(cursor.row)}${cursor.column ? `\x1b[${cursor.column}C` : ""}\x1b[?25h`;
    process.stdout.write(output + syncEnd);
    this.lines = lines;
    this.cursor = key;
  }

  clear() {
    process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
    this.reset();
  }

  /** Leaves the last frame's place empty and puts the cursor there. */
  finish() {
    process.stdout.write(`${this.moveTo(0)}\x1b[J\x1b[?25h`);
    this.reset();
  }

  private reset() {
    this.lines = [];
    this.row = 0;
    this.cursor = "";
  }
}
