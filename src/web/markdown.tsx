import type { ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { useState } from "preact/hooks";
import { type Token, type Tokens, lexer } from "marked";
import { highlight } from "../shared/highlight.ts";

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const decode = (text: string) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => entities[entity]!);

const Spans = ({ code, language }: { code: string; language?: string }) => (
  <>{highlight(code, language).map(({ text, tone }) => (tone === "plain" ? text : <span class={`code-${tone}`}>{text}</span>))}</>
);

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button class="quiet copy" onClick={copy}>
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const CodeBlock = ({ text, lang }: { text: string; lang?: string }) => (
  <div class="code-block">
    <CopyButton text={text} />
    <pre>
      <code>
        <Spans code={text} language={lang} />
      </code>
    </pre>
  </div>
);

/** Builds elements from tokens, so model output never becomes HTML. */
function render(tokens: Token[] = []): ComponentChildren {
  return tokens.map((token) => {
    const inner = () => ("tokens" in token && token.tokens ? render(token.tokens) : decode("text" in token ? token.text : token.raw));
    switch (token.type) {
      case "space":
      case "checkbox":
        return null;
      case "heading": {
        const Heading = `h${Math.min(6, token.depth + 2)}` as "h3";
        return <Heading>{inner()}</Heading>;
      }
      case "paragraph":
        return <p>{inner()}</p>;
      case "strong":
        return <strong>{inner()}</strong>;
      case "em":
        return <em>{inner()}</em>;
      case "del":
        return <del>{inner()}</del>;
      case "br":
        return <br />;
      case "hr":
        return <hr />;
      case "codespan":
        return <code>{decode(token.text)}</code>;
      case "code":
        return <CodeBlock text={token.text} lang={token.lang} />;
      case "blockquote":
        return <blockquote>{inner()}</blockquote>;
      case "link":
        return /^(https?:|mailto:)/i.test(token.href) ? (
          <a href={token.href} target="_blank" rel="noreferrer">
            {inner()}
          </a>
        ) : (
          <span>{inner()}</span>
        );
      case "list": {
        const { ordered, start, items } = token as Tokens.List;
        const children = items.map((item) => (
          <li class={item.task ? "task" : undefined}>
            {item.task && <span class={item.checked ? "dot done" : "dot"} />}
            {render(item.tokens)}
          </li>
        ));
        return ordered ? <ol start={Number(start) || 1}>{children}</ol> : <ul>{children}</ul>;
      }
      case "table": {
        const { header, rows } = token as Tokens.Table;
        return (
          <div class="table">
            <table>
              <thead>
                <tr>{header.map((cell) => <th class={cell.align ?? undefined}>{render(cell.tokens)}</th>)}</tr>
              </thead>
              <tbody>{rows.map((row) => <tr>{row.map((cell) => <td class={cell.align ?? undefined}>{render(cell.tokens)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        );
      }
      default:
        return inner();
    }
  });
}

export const Markdown = memo(({ text }: { text: string }) => <div class="prose">{render(lexer(text))}</div>);
