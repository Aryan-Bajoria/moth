export type Tone = "plain" | "dim" | "strong" | "soft";
interface Span {
  text: string;
  tone: Tone;
}

const keywords =
  "abstract as async await break case catch class const continue def default defer del do done elif else elsif end enum except export extends extern false fi final finally fn for from func function go if impl implements import in interface is lambda let match mod module mut namespace new nil none not null of or and package pass private protected pub public raise readonly ref return select self static struct super switch then this throw trait true try type typeof undefined union unless until use using var void when where while with yield";
const keywordSet = new Set(keywords.split(" "));
const hashComment = new Set(["py", "python", "sh", "bash", "zsh", "rb", "ruby", "yaml", "yml", "toml", "r", "make", "dockerfile"]);
const plainText = new Set(["", "text", "txt", "md", "markdown", "diff"]);

const literals = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\`(?:\\.|[^\`\\])*\``;
const words = String.raw`[A-Za-z_$][\w$]*|\d[\w.]*`;
const build = (comment: string) => new RegExp(`(${comment})|(${literals})|(${words})`, "g");
const cStyle = build(String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->`);
const hashStyle = build(String.raw`#[^\n]*`);

/** Syntax tones carried by weight and lightness, so colour stays free for diffs. */
export function highlight(code: string, language = ""): Span[] {
  const name = language.toLowerCase();
  if (plainText.has(name)) return [{ text: code, tone: "plain" }];
  const spans: Span[] = [];
  let end = 0;
  for (const match of code.matchAll(hashComment.has(name) ? hashStyle : cStyle)) {
    const [text, comment, literal] = match;
    const tone: Tone = comment ? "dim" : literal ? "soft" : keywordSet.has(text) ? "strong" : "plain";
    if (tone === "plain") continue;
    if (match.index > end) spans.push({ text: code.slice(end, match.index), tone: "plain" });
    spans.push({ text, tone });
    end = match.index + text.length;
  }
  if (end < code.length) spans.push({ text: code.slice(end), tone: "plain" });
  return spans;
}
