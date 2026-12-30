import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "../src/tui/editor.ts";
import { KeyParser } from "../src/tui/keys.ts";
import { renderMarkdown } from "../src/tui/markdown.ts";
import { clean, cut, width } from "../src/tui/style.ts";

const names = (input: string) => new KeyParser().parse(input).map(({ name, text }) => (text ? `${name}:${text}` : name));

test("keys", () => {
  assert.deepEqual(names("hi\r"), ["text:hi", "enter"]);
  assert.deepEqual(names("\x1b[A\x1b[Z\x1b"), ["up", "shift+tab", "escape"]);
  assert.deepEqual(names("\x1b[13;2u\x1b\r\n"), ["newline", "newline", "newline"]);
  assert.deepEqual(names("\x1b[27u\x1b[99;5u\x03"), ["escape", "ctrl+c", "ctrl+c"]);
  const parser = new KeyParser();
  assert.deepEqual(parser.parse("\x1b[200~one\r\ntw"), []);
  assert.deepEqual(parser.parse("o\x1b[201~!"), [{ name: "paste", text: "one\ntwo" }, { name: "text", text: "!" }]);
});

test("editor moves by character, word and line, and recalls history", () => {
  const editor = new Editor();
  const press = (...keys: string[]) => keys.forEach((name) => editor.handle({ name, text: "" }));
  editor.insert("one two 👩‍👩‍👧");
  press("backspace", "ctrl+w");
  assert.equal(editor.text, "one ");
  editor.insert("\nlonger line");
  press("up");
  assert.equal(editor.cursor, 4);
  editor.take();
  editor.insert("draft");
  press("up");
  assert.equal(editor.text, "one \nlonger line");
  press("down");
  assert.equal(editor.text, "draft");
});

test("editor layout puts the cursor on the right cell for wide characters", () => {
  const editor = new Editor();
  editor.insert("日本語x");
  assert.deepEqual(editor.layout(6, 5), { lines: ["日本語", "x"], row: 1, column: 1 });
});

test("text from files cannot send terminal codes", () => {
  assert.equal(clean("a\x1b[2Jb\x1b]0;title\x07c\rd"), "abcd");
});

test("markdown fits its width", () => {
  const lines = renderMarkdown("# Title\n\nSome **bold** text that is long enough to wrap.\n\n- one\n- two\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nconst x = 1; // note\n```", 24);
  assert.ok(lines.every((line) => width(line) <= 24));
  assert.match(clean(lines.join("\n")), /• one\n• two/);
  assert.equal(width(cut("日本語日本語", 5)) <= 5, true);
});
