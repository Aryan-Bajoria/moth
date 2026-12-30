import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname } from "node:path";
import { listCommands, runCommand } from "../core/commands.ts";
import { suggestFiles } from "../core/mentions.ts";
import { modelName } from "../core/models.ts";
import { expand, home } from "../core/paths.ts";
import { getPrompt, listPersonas } from "../core/prompt.ts";
import { Session, type SessionOptions } from "../core/session.ts";
import { hasAnyKey, isUsable } from "../core/providers.ts";
import { duration, modeLabels, percent } from "../shared/format.ts";
import { askDetail, isWaiting } from "../shared/transcript.ts";
import { toAnsi } from "../shared/mascot.ts";
import type { Ask, CommandResult, ImageInput, Item, Mode, SessionEvent } from "../shared/types.ts";
import { Editor } from "./editor.ts";
import { diffLines, itemLines, todoLines, toolLines } from "./items.ts";
import { type Key, KeyParser } from "./keys.ts";
import { renderMarkdown } from "./markdown.ts";
import { Screen } from "./screen.ts";
import { bold, clean, cut, gray, green, purple, width, wrapText } from "./style.ts";

interface Row {
  label: string;
  hint?: string;
  marked?: boolean;
}
interface Menu {
  title: string;
  rows: (Row & { command: string })[];
}
interface Suggestions {
  from: number;
  rows: (Row & { insert: string })[];
}

const drawEvery = 33;
const maxColumns = 110;
const listRows = 8;
const editorRows = 10;
const imageTypes: Record<string, ImageInput["mediaType"]> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const wings = [
  ["\\", "/"],
  ["-", "-"],
  ["/", "\\"],
  ["-", "-"],
];
const modes = Object.keys(modeLabels) as Mode[];
const modeColors: Record<Mode, (text: string) => string> = { ask: gray, edit: green, plan: purple, auto: green };

const help = `**Keys**
- \`Enter\` sends. \`Shift+Enter\`, \`Alt+Enter\` or \`Ctrl+J\` adds a line.
- \`Shift+Tab\` changes what needs your approval.
- \`Esc\` stops the current turn. \`Ctrl+C\` twice quits.
- \`Ctrl+O\` shows the full output of the latest tool call.
- \`@\` mentions a file. \`!\` before a command runs it yourself. Drop an image on the window to attach it.

**Commands**`;

export class Tui {
  private session!: Session;
  private readonly cwd: string;
  private readonly screen = new Screen();
  private readonly editor = new Editor();
  private readonly keys = new KeyParser();
  private readonly uncommitted = new Set<string>();
  private unsubscribe = () => {};
  private printed = 0;
  private lines: string[] = [];
  private lastPrinted?: Item;
  private images: ImageInput[] = [];
  private menu?: Menu;
  private suggestions?: Suggestions;
  private dismissed = "";
  private selected = 0;
  private checked = new Set<string>();
  private quitArmed = false;
  private timer?: NodeJS.Timeout;
  private ticker?: NodeJS.Timeout;
  private quit!: () => void;

  constructor(options: SessionOptions) {
    this.cwd = options.cwd;
    this.attach(new Session(options));
  }

  async run(firstMessage?: string) {
    const { stdin, stdout } = process;
    stdin.setRawMode(true).setEncoding("utf8").resume();
    stdout.write("\x1b[?2004h\x1b[>1u");
    stdin.on("data", (data: string) => {
      for (const key of this.keys.parse(data)) this.press(key);
      this.draw();
    });
    let resizing: NodeJS.Timeout | undefined;
    stdout.on("resize", () => {
      clearTimeout(resizing);
      resizing = setTimeout(() => this.repaint(), 120);
    });
    const done = new Promise<void>((resolve) => (this.quit = resolve));
    process.once("SIGTERM", this.quit);
    process.once("SIGHUP", this.quit);
    this.lines.push(...this.welcome());
    if (firstMessage) this.submit(firstMessage);
    this.draw();
    await done;
    this.unsubscribe();
    clearInterval(this.ticker);
    clearTimeout(this.timer);
    this.screen.finish();
    stdout.write("\x1b[<u\x1b[?2004l");
    stdin.setRawMode(false).pause();
    this.session.close();
    if (this.session.items.some(({ type }) => type === "user")) stdout.write(`${gray(`Continue this chat with: moth --resume ${this.session.id}`)}\n`);
  }

  private get columns() {
    return Math.min(maxColumns, process.stdout.columns || 80);
  }

  // Session

  private attach(session: Session) {
    this.unsubscribe();
    this.session = session;
    this.printed = 0;
    this.lastPrinted = undefined;
    this.uncommitted.clear();
    this.unsubscribe = session.subscribe((event) => this.receive(event));
  }

  private open(id: string) {
    if (id === this.session.id) return;
    const resume = id === "new" ? undefined : id;
    this.session.close();
    this.attach(new Session({ cwd: this.cwd, resume }));
    this.repaint();
  }

  private receive(event: SessionEvent) {
    if (event.type === "state") this.animate(event.state.busy);
    else if (!event.parent) {
      if (event.type === "add") this.uncommitted.add(event.item.id);
      if (event.type === "commit") this.uncommitted.delete(event.id);
      if (event.type === "drop") this.printed = Math.min(this.printed, this.session.items.length);
    }
    this.draw();
  }

  private animate(busy: boolean) {
    if (busy && !this.ticker) this.ticker = setInterval(() => this.draw(), 160);
    if (!busy) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  // Input

  private get ask(): Ask | undefined {
    return this.session.state.asks[0];
  }

  private press(key: Key) {
    if (key.name !== "ctrl+c") this.quitArmed = false;
    if (this.menu ? this.pressMenu(key) : this.suggestions ? this.pressSuggestion(key) : this.ask && this.pressAsk(key, this.ask)) return;
    switch (key.name) {
      case "enter":
        if (this.editor.text.endsWith("\\") && this.editor.cursor === this.editor.text.length) {
          this.editor.handle({ name: "backspace", text: "" });
          this.editor.insert("\n");
        } else if (this.ask) this.reply(this.ask, [], this.editor.take());
        else this.submit(this.editor.take());
        break;
      case "escape":
        if (this.session.state.busy) this.interrupt();
        else this.editor.set("");
        break;
      case "ctrl+c":
        if (this.editor.text) this.editor.set("");
        else if (this.session.state.busy) this.interrupt();
        else if (this.quitArmed) this.quit();
        else this.quitArmed = true;
        break;
      case "ctrl+d":
        if (!this.editor.text) this.quit();
        break;
      case "ctrl+l":
        this.repaint();
        break;
      case "ctrl+o":
        this.showLatest();
        break;
      case "shift+tab":
        this.session.setMode(modes[(modes.indexOf(this.session.state.mode) + 1) % modes.length]!);
        break;
      case "paste":
        if (!this.attachImage(key.text)) this.editor.handle(key);
        break;
      default:
        this.editor.handle(key);
    }
    void this.suggest();
  }

  /** Handles list keys. Returns true when the key was used. */
  private move(key: Key, count: number): boolean {
    if (key.name !== "up" && key.name !== "down") return false;
    this.selected = (this.selected + (key.name === "up" ? count - 1 : 1)) % count;
    return true;
  }

  private pressMenu(key: Key): boolean {
    const { rows } = this.menu!;
    if (this.move(key, rows.length)) return true;
    if (key.name === "enter") {
      const { command } = rows[this.selected]!;
      this.menu = undefined;
      void this.command(command);
    } else if (key.name === "escape" || key.name === "ctrl+c") this.menu = undefined;
    return true;
  }

  private pressSuggestion(key: Key): boolean {
    const { rows, from } = this.suggestions!;
    if (this.move(key, rows.length)) return true;
    if (key.name === "escape") {
      this.dismissed = this.editor.text;
      this.suggestions = undefined;
      return true;
    }
    if (key.name !== "tab" && key.name !== "enter") return false;
    const { insert } = rows[this.selected]!;
    const typed = this.editor.text.slice(from, this.editor.cursor);
    this.suggestions = undefined;
    if (key.name === "enter" && typed === insert.trim()) return false;
    this.editor.complete(from, insert);
    if (key.name === "enter" && insert.startsWith("/")) return false;
    return true;
  }

  private pressAsk(key: Key, ask: Ask): boolean {
    if (this.editor.text) return false;
    if (this.move(key, ask.choices.length)) return true;
    const digit = key.name === "text" ? Number(key.text) - 1 : -1;
    const direct = ask.choices[digit];
    const current = direct ?? ask.choices[this.selected]!;
    if (ask.multiple && (direct || (key.name === "text" && key.text === " "))) {
      if (!this.checked.delete(current.id)) this.checked.add(current.id);
      return true;
    }
    if (key.name !== "enter" && !direct) return false;
    this.reply(ask, ask.multiple && this.checked.size ? [...this.checked] : [current.id]);
    return true;
  }

  private reply(ask: Ask, choices: string[], text?: string) {
    this.selected = 0;
    this.checked.clear();
    this.session.answer(ask.id, { choices, text: text?.trim() || undefined });
  }

  private interrupt() {
    const waiting = this.session.interrupt();
    if (waiting.length && !this.editor.text) this.editor.set(waiting.join("\n"));
  }

  private attachImage(text: string): boolean {
    const path = expand(text.trim().replace(/^file:\/\//, "").replace(/^(['"])(.*)\1$/, "$2").replaceAll("\\ ", " "), this.cwd);
    const mediaType = imageTypes[extname(path).toLowerCase()];
    if (!mediaType || text.trim().includes("\n") || !existsSync(path)) return false;
    this.images.push({ mediaType, data: readFileSync(path).toString("base64") });
    return true;
  }

  private submit(input: string) {
    const text = input.trim();
    if (!text && !this.images.length) return;
    this.selected = 0;
    if (/^\/[\w-]+(\s|$)/.test(text)) return void this.command(text);
    if (text.startsWith("!") && text.length > 1) return void this.runOwn(text.slice(1).trim());
    this.session.send(text, this.images);
    this.images = [];
  }

  /** Runs the user's own command and shows it. The agent is not involved. */
  private async runOwn(command: string) {
    const shell = this.session.shells.start(command, this.cwd);
    this.session.shells.keep(shell);
    await shell.done;
    const failed = shell.exit !== "exit code 0";
    this.print(["", ...toolLines({ type: "tool", id: "", name: "own", title: command, status: failed ? "failed" : "done", text: shell.output }, this.columns, true)]);
  }

  private async command(input: string) {
    if (input === "/quit" || input === "/exit") return this.quit();
    if (input === "/help") return this.showHelp();
    const { session } = this;
    const result: CommandResult = (await runCommand(session, input)) ?? {};
    if (result.prompt) session.send(result.prompt);
    if (result.open) {
      try {
        this.open(result.open);
      } catch (error) {
        result.text = (error as Error).message;
      }
    }
    if (result.pick) {
      const { title, options } = result.pick;
      this.menu = { title, rows: options.map(({ label, hint, command, current }) => ({ label, hint, command, marked: current })) };
      this.selected = Math.max(0, options.findIndex(({ current }) => current));
    }
    if (result.view === "prompt") result.text = this.describePrompt();
    if (result.text) this.print(["", ...this.markdown(result.text)]);
    this.draw();
  }

  private describePrompt(): string {
    const { text, custom } = getPrompt();
    const persona = listPersonas().find(({ id }) => id === this.session.state.persona);
    const place = `${home.replace(homedir(), "~")}/system-prompt.md`;
    const source = custom ? `Your own prompt, from \`${place}\`. Delete the file to go back to the original.` : `The original prompt. To change it, save your version as \`${place}\`, or edit it in \`moth app\`.`;
    return `${source}\n\nPersona: **${persona?.name}**. Change it with \`/persona\`.\n\n---\n\n${text}`;
  }

  private showHelp() {
    const rows = listCommands(this.cwd).map(({ name, args, description }) => `- \`/${name}${args ? ` ${args}` : ""}\` ${description}`);
    this.print(["", ...this.markdown(`${help}\n${rows.join("\n")}\n- \`/quit\` Leave Moth`)]);
  }

  private showLatest() {
    const latest = this.session.items.findLast((item) => item.type === "tool");
    if (latest) this.print(["", ...toolLines(latest, this.columns, true)]);
  }

  private async suggest() {
    const { text, cursor } = this.editor;
    const before = text.slice(0, cursor);
    const command = /^\/([\w-]*)$/.exec(before);
    const mention = /(?:^|\s)@([^\s]*)$/.exec(before);
    if (text === this.dismissed || (!command && !mention)) {
      this.suggestions = undefined;
      return;
    }
    let next: Suggestions;
    if (command) {
      const rows = [...listCommands(this.cwd), { name: "help", description: "Show keys and commands", args: undefined }, { name: "quit", description: "Leave Moth", args: undefined }]
        .filter(({ name }) => name.startsWith(command[1]!))
        .map(({ name, description, args }) => ({ label: `/${name}`, hint: description, insert: `/${name}${args?.startsWith("<") ? " " : ""}` }));
      next = { from: 0, rows };
    } else {
      const paths = await suggestFiles(this.cwd, mention![1]!);
      if (this.editor.text !== text || this.editor.cursor !== cursor) return;
      next = { from: cursor - mention![1]!.length, rows: paths.map((path) => ({ label: path, insert: `${path} ` })) };
    }
    this.suggestions = next.rows.length ? next : undefined;
    this.selected = 0;
    this.draw();
  }

  // Output

  private markdown = (text: string) => renderMarkdown(text, this.columns - 4).map((line) => (line ? `  ${line}` : ""));

  private print(lines: string[]) {
    this.flush();
    this.lines.push(...lines);
    this.draw();
  }

  private welcome(): string[] {
    const { model, effort, persona } = this.session.state;
    const name = listPersonas().find(({ id }) => id === persona)?.name;
    const facts = [bold("Moth"), gray(this.cwd.replace(homedir(), "~")), gray(`${modelName(model)}, ${effort} effort`), gray(`${name} persona`)];
    const art = process.env.NO_COLOR ? [] : toAnsi("open");
    const beside = art.map((line, index) => `  ${line}   ${facts[index - 1] ?? ""}`.trimEnd());
    const hint = isUsable(model)
      ? "Type / for commands or @ to mention a file."
      : hasAnyKey()
        ? "Type /model to choose a model for your API key."
        : "Add an API key from any provider to start: quit and run `moth key`, or type /key followed by the key.";
    return ["", ...(art.length ? beside : facts.map((fact) => `  ${fact}`)), "", ...this.markdown(hint)];
  }

  /** Moves finished items from the live area into the lines waiting to be printed. */
  private flush() {
    const { items } = this.session;
    while (this.printed < items.length && !this.uncommitted.has(items[this.printed]!.id)) {
      const item = items[this.printed++]!;
      this.lines.push(...itemLines(item, this.lastPrinted, this.columns));
      this.lastPrinted = item;
    }
  }

  private repaint() {
    this.printed = 0;
    this.lastPrinted = undefined;
    this.screen.clear();
    this.lines = this.welcome();
    this.draw();
  }

  private draw() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flush();
      const finished = this.lines;
      this.lines = [];
      this.screen.draw(finished, this.frame());
    }, drawEvery);
  }

  private list(rows: Row[], checked?: (index: number) => boolean): string[] {
    const top = Math.max(0, Math.min(this.selected - listRows + 2, rows.length - listRows));
    const labels = rows.map(({ label }) => cut(clean(label), Math.floor(this.columns * 0.6)));
    const labelWidth = Math.max(...labels.map((label) => width(label)));
    return rows.slice(top, top + listRows).map(({ hint, marked }, offset) => {
      const index = top + offset;
      const active = index === this.selected;
      const box = checked ? (checked(index) ? `${green("●")} ` : `${gray("○")} `) : "";
      const label = labels[index]!;
      const room = this.columns - labelWidth - 10;
      const tail = [marked ? "current" : "", hint ?? ""].filter(Boolean).join(", ");
      return `  ${active ? purple("›") : " "} ${box}${active ? bold(label) : label}${" ".repeat(labelWidth - width(label))}  ${room > 8 ? gray(cut(clean(tail), room)) : ""}`.trimEnd();
    });
  }

  private askPanel(ask: Ask): string[] {
    const { columns } = this;
    const rows = Math.max(6, (process.stdout.rows || 24) - ask.choices.length - 10);
    const text = askDetail(ask);
    const detail = ask.diff
      ? diffLines(ask.diff, columns - 4, rows)
      : !text
        ? []
        : ask.kind === "permission"
          ? clean(text).split("\n").flatMap((line) => wrapText(line, columns - 4))
          : renderMarkdown(text, columns - 4);
    const shown = detail.length > rows ? [...detail.slice(0, rows), gray(`… ${detail.length - rows} more lines`)] : detail;
    const keys = ask.multiple ? "Space marks, Enter confirms, or type a reply" : ask.allowText ? "Enter picks, or type a reply" : "Enter picks";
    return [
      "",
      ...wrapText(bold(clean(ask.title)), columns - 4, "  "),
      ...shown.map((line) => `    ${line}`),
      "",
      ...this.list(ask.choices, ask.multiple ? (index) => this.checked.has(ask.choices[index]!.id) : undefined),
      gray(`    ${keys}`),
    ];
  }

  private status(): string {
    const { activity, busySince } = this.session.state;
    const [left, right] = wings[Math.floor(Date.now() / 160) % wings.length]!;
    const elapsed = duration(Math.floor((Date.now() - busySince) / 1000) * 1000).replace(".0", "");
    return `  ${green(left!)}${gray("|")}${purple(right!)} ${cut(clean(activity).replaceAll("\n", " "), this.columns - 34)}  ${gray(`${elapsed}, esc to stop`)}`;
  }

  private footer(): string {
    const { mode, model, effort, usage, compactAt } = this.session.state;
    if (this.quitArmed) return gray("  Press Ctrl+C again to quit");
    const parts = [`${modelName(model)} ${effort}`];
    if (usage.context) parts.push(`${percent(usage.context, compactAt)} context`);
    if (this.images.length) parts.push(`${this.images.length} ${this.images.length === 1 ? "image" : "images"} attached`);
    return `  ${modeColors[mode](modeLabels[mode].label)}   ${gray(parts.join("   "))}`;
  }

  private frame() {
    const { columns, editor, session, ask, menu, suggestions } = this;
    const { state } = session;
    const height = process.stdout.rows || 24;
    let previous = this.lastPrinted;
    const live = session.items.slice(this.printed).flatMap((item) => {
      if (isWaiting(item, ask)) return [];
      const lines = itemLines(item, previous, columns);
      previous = item;
      return lines;
    });
    const above: string[] = [];
    if (state.todos.length && state.busy && !ask) above.push("", ...todoLines(state.todos, columns));
    if (state.busy && !ask) above.push("", this.status());
    for (const text of state.queued) above.push(gray(`  Next: ${cut(clean(text).replaceAll("\n", " "), columns - 10)}`));
    if (ask) above.push(...this.askPanel(ask));
    if (menu) above.push("", `  ${bold(menu.title)}`, ...this.list(menu.rows));

    const { lines, row, column } = editor.layout(columns - 3, editorRows);
    const placeholder = ask ? "" : state.busy ? "Add to the current turn" : session.items.length ? "" : "What should we work on?";
    const field = editor.text ? lines : [gray(placeholder)];
    const input = field.map((line, index) => `${index ? " " : purple("›")} ${line}`);
    const below = suggestions && !menu ? this.list(suggestions.rows) : [this.footer()];
    const fixed = [...above, "", ...input, "", ...below];
    const room = Math.max(0, height - fixed.length - 1);
    const frame = [...(room ? live.slice(-room) : []), ...fixed].slice(-(height - 1));
    return { lines: frame, cursor: { row: Math.max(0, frame.length - below.length - 1 - input.length + row), column: column + 2 } };
  }
}

