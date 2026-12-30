export interface Key {
  /** `enter`, `up`, `ctrl+a`, `alt+b`, `text`, `paste` and so on. */
  name: string;
  text: string;
}

const sequences: Record<string, string> = {
  "[A": "up",
  "[B": "down",
  "[C": "right",
  "[D": "left",
  OA: "up",
  OB: "down",
  OC: "right",
  OD: "left",
  "[H": "home",
  "[F": "end",
  OH: "home",
  OF: "end",
  "[1~": "home",
  "[4~": "end",
  "[3~": "delete",
  "[Z": "shift+tab",
  "[1;3C": "alt+f",
  "[1;3D": "alt+b",
  "[1;5C": "alt+f",
  "[1;5D": "alt+b",
  "[27;2;13~": "newline",
};
const controls: Record<string, string> = { "\r": "enter", "\n": "newline", "\t": "tab", "\x7f": "backspace", "\b": "backspace" };

/** Terminals with the Kitty keyboard protocol send `code;modifiers u` for modified keys. */
function extendedKey(sequence: string): string | undefined {
  const match = /^\[(\d+)(?:;(\d+))?u$/.exec(sequence);
  if (!match) return undefined;
  const code = Number(match[1]);
  const modifiers = Number(match[2] ?? 1) - 1;
  if (code === 13) return modifiers ? "newline" : "enter";
  if (code === 27) return "escape";
  if (code === 9) return modifiers & 1 ? "shift+tab" : "tab";
  if (code === 127) return modifiers ? "ctrl+w" : "backspace";
  const char = String.fromCharCode(code);
  if (modifiers & 4) return `ctrl+${char}`;
  return modifiers & 2 ? `alt+${char}` : undefined;
}

const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";

/** Turns raw terminal input into keys. Keeps partial pastes until the rest arrives. */
export class KeyParser {
  private pending = "";

  parse(data: string): Key[] {
    let input = this.pending + data;
    this.pending = "";
    const keys: Key[] = [];
    while (input) {
      if (input.startsWith(pasteStart)) {
        const end = input.indexOf(pasteEnd);
        if (end < 0) {
          this.pending = input;
          break;
        }
        keys.push({ name: "paste", text: input.slice(pasteStart.length, end).replace(/\r\n?/g, "\n") });
        input = input.slice(end + pasteEnd.length);
        continue;
      }
      const [key, length] = this.next(input);
      if (key.name) keys.push(key);
      input = input.slice(length);
    }
    return keys;
  }

  private next(input: string): [Key, number] {
    const char = input[0]!;
    if (char === "\x1b") {
      const sequence = /^\x1b(\[[\d;?]*[ -/]*[@-~]|O[A-Z])/.exec(input);
      if (sequence) return [{ name: sequences[sequence[1]!] ?? extendedKey(sequence[1]!) ?? "", text: "" }, sequence[0].length];
      if (input.length === 1 || input[1] === "\x1b") return [{ name: "escape", text: "" }, 1];
      const second = input[1]!;
      const name = second === "\r" || second === "\n" ? "newline" : second === "\x7f" ? "ctrl+w" : `alt+${second}`;
      return [{ name, text: "" }, 2];
    }
    if (controls[char]) return [{ name: controls[char], text: "" }, 1];
    if (char < " ") return [{ name: `ctrl+${String.fromCharCode(char.charCodeAt(0) + 96)}`, text: "" }, 1];
    const text = /^[^\x00-\x1f\x7f]+/.exec(input)![0];
    return [{ name: "text", text }, text.length];
  }
}
