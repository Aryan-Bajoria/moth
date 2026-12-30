import { memo } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { duration } from "../shared/format.ts";
import { askDetail, isWaiting } from "../shared/transcript.ts";
import type { Answer, Ask, FileDiff, Item, SessionState, Todo, ToolItem } from "../shared/types.ts";
import { Markdown } from "./markdown.tsx";
import { Moth } from "./moth.tsx";

const nearBottom = 80;

export const Counts = ({ added, removed }: FileDiff) => (
  <span class="counts">
    <span class="added">+{added}</span> <span class="removed">−{removed}</span>
  </span>
);

export function Diff({ hunks }: FileDiff) {
  return (
    <div class="diff">
      {hunks.map(({ oldStart, newStart, lines }) => {
        let before = oldStart;
        let after = newStart;
        return (
          <div class="hunk">
            {lines.map((line) => {
              const sign = line[0];
              const number = sign === "-" ? before : after;
              if (sign !== "+") before++;
              if (sign !== "-") after++;
              return (
                <div class={sign === "+" ? "line added" : sign === "-" ? "line removed" : "line"}>
                  <span class="number">{number}</span>
                  <span class="sign">{sign}</span>
                  {line.slice(1)}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

const Todos = ({ todos }: { todos: Todo[] }) => (
  <ul class="todos">
    {todos.map(({ text, status }) => (
      <li class={status}>
        <span class={`dot ${status}`} />
        {text}
      </li>
    ))}
  </ul>
);

function Tool({ item }: { item: ToolItem }) {
  const { status, title, diff, text, children = [], ms = 0 } = item;
  const failed = status === "failed";
  const [open, setOpen] = useState<boolean>();
  const shown = open ?? (Boolean(diff) || failed || item.name === "propose_plan" || (status === "running" && Boolean(text)));
  const steps = children.filter((child) => child.type === "tool");
  const hasBody = Boolean(diff || text || steps.length);
  const markdown = item.name === "propose_plan" || item.name === "task";
  return (
    <div class="tool">
      <button class="tool-head" onClick={() => setOpen(!shown)} aria-expanded={hasBody ? shown : undefined} disabled={!hasBody}>
        <span class={`dot ${status}`} />
        <span class="tool-title">{title}</span>
        {diff && <Counts {...diff} />}
        {failed && <span class="removed">failed</span>}
        {steps.length > 0 && <span class="muted">{steps.length === 1 ? "1 step" : `${steps.length} steps`}</span>}
        {ms >= 1000 && <span class="muted">{duration(ms)}</span>}
      </button>
      {shown && hasBody && (
        <div class="tool-body">
          {steps.map((step) => (
            <Tool key={step.id} item={step} />
          ))}
          {diff ? <Diff {...diff} /> : text && (markdown ? <Markdown text={text} /> : <pre class="output">{text}</pre>)}
        </div>
      )}
    </div>
  );
}

const Row = memo(({ item }: { item: Item }) => {
  switch (item.type) {
    case "user":
      return (
        <div class="row user">
          {item.text}
          {item.images && <span class="muted"> {item.images === 1 ? "1 image" : `${item.images} images`}</span>}
        </div>
      );
    case "text":
      return (
        <div class="row">
          <Markdown text={item.text} />
        </div>
      );
    case "note":
      return (
        <details class="row note">
          <summary>{item.text.trim().split("\n", 1)[0]}</summary>
          <Markdown text={item.text.trim().split("\n").slice(1).join("\n")} />
        </details>
      );
    case "notice":
      return (
        <div class={item.tone ? "row notice error" : "row notice"} role={item.tone && "alert"}>
          <Markdown text={item.text} />
        </div>
      );
    case "tool":
      return <Tool item={item} />;
  }
});

function AskCard({ ask, onAnswer }: { ask: Ask; onAnswer: (answer: Answer) => void }) {
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), [ask.id]);
  const reply = text.trim() || undefined;
  const toggle = (id: string) => setChecked(checked.includes(id) ? checked.filter((value) => value !== id) : [...checked, id]);
  const question = ask.kind === "question";
  const detail = askDetail(ask);
  return (
    <section class="ask" aria-label="Moth needs an answer">
      <h2>{ask.title}</h2>
      {ask.diff ? <Diff {...ask.diff} /> : detail && (ask.kind === "plan" ? <Markdown text={detail} /> : <pre class="output">{detail}</pre>)}
      <div class={question ? "choices stacked" : "choices"}>
        {ask.choices.map(({ id, label, hint }, index) => (
          <button
            ref={index ? undefined : first}
            class={index === 0 && !question ? "primary" : checked.includes(id) ? "selected" : ""}
            aria-pressed={ask.multiple ? checked.includes(id) : undefined}
            onClick={() => (ask.multiple ? toggle(id) : onAnswer({ choices: [id], text: reply }))}
          >
            {label}
            {hint && <span class="hint">{hint}</span>}
          </button>
        ))}
      </div>
      {ask.allowText && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (reply || checked.length) onAnswer({ choices: checked, text: reply });
          }}
        >
          <input value={text} onInput={(event) => setText(event.currentTarget.value)} placeholder={question ? "Or write your own answer" : "Or say what to do instead"} aria-label="Reply" />
          <button disabled={!reply && !checked.length}>Reply</button>
        </form>
      )}
    </section>
  );
}

function Status({ state }: { state: SessionState }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div class="status" role="status">
      <Moth scale={2} flying />
      <span class="status-text">{state.activity}</span>
      <span class="muted">{duration(Math.max(0, Math.floor((now - state.busySince) / 1000)) * 1000).replace(".0", "")}</span>
    </div>
  );
}

interface Props {
  items: Item[];
  state: SessionState;
  onAnswer(ask: string, answer: Answer): void;
}

export function Transcript({ items, state, onAnswer }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [ask] = state.asks;
  const toEnd = () => {
    if (follow.current) area.current!.scrollTop = area.current!.scrollHeight;
  };
  useLayoutEffect(toEnd, [items, state]);
  useEffect(() => {
    const observer = new ResizeObserver(toEnd);
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const { scrollTop, scrollHeight, clientHeight } = area.current!;
    follow.current = scrollHeight - scrollTop - clientHeight < nearBottom;
  };
  return (
    <div class="transcript" ref={area} onScroll={onScroll}>
      <div class="column">
        {items.filter((item) => !isWaiting(item, ask)).map((item) => (
          <Row key={item.id} item={item} />
        ))}
        {state.busy && !ask && state.todos.length > 0 && <Todos todos={state.todos} />}
        {ask ? <AskCard key={ask.id} ask={ask} onAnswer={(answer) => onAnswer(ask.id, answer)} /> : state.busy && <Status state={state} />}
        {state.queued.map((text) => (
          <div class="row user queued">{text}</div>
        ))}
      </div>
    </div>
  );
}
