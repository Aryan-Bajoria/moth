import type { TargetedKeyboardEvent } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { modeLabels, percent } from "../shared/format.ts";
import type { CommandInfo, CommandResult, ImageInput, Mode, SessionState } from "../shared/types.ts";
import { api } from "./api.ts";

const modes = Object.keys(modeLabels) as Mode[];
const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export type Pick = NonNullable<CommandResult["pick"]>;
interface Suggestion {
  label: string;
  hint?: string;
  insert: string;
}

const readImage = (file: File) =>
  new Promise<ImageInput>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve({ mediaType: file.type as ImageInput["mediaType"], data: (reader.result as string).split(",")[1]! });
    reader.readAsDataURL(file);
  });

/** Arrow keys move the selection, Enter or Tab picks, Escape closes. */
function List<T extends { label: string; hint?: string; current?: boolean }>({ rows, selected, onPick }: { rows: T[]; selected: number; onPick(row: T): void }) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => active.current?.scrollIntoView({ block: "nearest" }), [selected]);
  return (
    <ul class="list" role="listbox">
      {rows.map((row, index) => (
        <li>
          <button ref={index === selected ? active : undefined} role="option" aria-selected={index === selected} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(row)}>
            <span>{row.label}</span>
            {row.current && <span class="dot done" />}
            {row.hint && <span class="hint">{row.hint}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  state: SessionState;
  models: { id: string; name: string }[];
  personas: Record<string, string>;
  pick?: Pick;
  onPick(pick?: Pick): void;
  onCommand(text: string): void;
}

export function Composer({ state, models, personas, pick, onPick, onCommand }: Props) {
  const { id, cwd, busy, mode, usage } = state;
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageInput[]>([]);
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [suggestions, setSuggestions] = useState<{ from: number; rows: Suggestion[] }>();
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const latest = useRef("");

  useEffect(() => field.current?.focus(), [id]);
  useEffect(() => void api.commands(cwd).then(setCommands), [cwd]);
  useEffect(() => setSelected(Math.max(0, pick?.options.findIndex(({ current }) => current) ?? 0)), [pick]);
  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);

  const suggest = async (value: string, cursor: number) => {
    latest.current = value;
    const before = value.slice(0, cursor);
    const command = /^\/([\w-]*)$/.exec(before);
    const mention = /(?:^|\s)@([^\s]*)$/.exec(before);
    setSelected(0);
    if (command) {
      const rows = commands.filter(({ name }) => name.startsWith(command[1]!)).map(({ name, description, args }) => ({ label: `/${name}`, hint: description, insert: `/${name}${args?.startsWith("<") ? " " : ""}` }));
      return setSuggestions(rows.length ? { from: 0, rows } : undefined);
    }
    if (!mention) return setSuggestions(undefined);
    const paths = await api.files(cwd, mention[1]!);
    if (latest.current !== value) return;
    setSuggestions(paths.length ? { from: cursor - mention[1]!.length, rows: paths.map((path) => ({ label: path, insert: `${path} ` })) } : undefined);
  };

  const submit = async (value = text) => {
    const message = value.trim();
    if (!message && !images.length) return;
    const attached = images;
    setText("");
    setImages([]);
    setSuggestions(undefined);
    setError("");
    if (/^\/[\w-]+(\s|$)/.test(message)) return onCommand(message);
    try {
      await api.send(id, message, attached);
    } catch (reason) {
      setText(message);
      setImages(attached);
      setError((reason as Error).message);
    }
  };

  const accept = ({ insert }: Suggestion) => {
    const { from } = suggestions!;
    const next = text.slice(0, from) + insert + text.slice(field.current!.selectionStart);
    setSuggestions(undefined);
    if (insert.startsWith("/") && !insert.endsWith(" ")) return void submit(insert);
    setText(next);
    field.current!.focus();
  };

  const choose = (row: Pick["options"][number]) => {
    onPick(undefined);
    onCommand(row.command);
    field.current!.focus();
  };

  const stop = async () => {
    field.current!.focus();
    const waiting = await api.interrupt(id);
    if (waiting.length) setText((current) => current || waiting.join("\n"));
  };

  const onKeyDown = (event: TargetedKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.isComposing) return;
    const count = pick?.options.length ?? suggestions?.rows.length;
    const handled = () => event.preventDefault();
    if (count && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      handled();
      setSelected((selected + (event.key === "ArrowUp" ? count - 1 : 1)) % count);
    } else if (count && ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && !event.shiftKey))) {
      handled();
      if (pick) choose(pick.options[selected]!);
      else accept(suggestions!.rows[selected]!);
    } else if (event.key === "Escape") {
      if (pick) onPick(undefined);
      else if (suggestions) setSuggestions(undefined);
      else if (busy) void stop();
    } else if (event.key === "Tab" && event.shiftKey) {
      handled();
      onCommand(`/mode ${modes[(modes.indexOf(mode) + 1) % modes.length]}`);
    } else if (event.key === "Enter" && !event.shiftKey) {
      handled();
      void submit();
    }
  };

  const attach = async (files: Iterable<File>) => {
    const accepted = [...files].filter(({ type }) => imageTypes.includes(type));
    if (accepted.length) setImages([...images, ...(await Promise.all(accepted.map(readImage)))]);
    return accepted.length > 0;
  };

  return (
    <div class="composer column">
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {pick ? (
        <div class="popup">
          <h2>{pick.title}</h2>
          <List rows={pick.options} selected={selected} onPick={choose} />
        </div>
      ) : (
        suggestions && (
          <div class="popup">
            <List rows={suggestions.rows} selected={selected} onPick={accept} />
          </div>
        )
      )}
      <div
        class="field"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void attach(event.dataTransfer?.files ?? []);
        }}
      >
        {images.length > 0 && (
          <div class="images">
            {images.map(({ mediaType, data }, index) => (
              <button aria-label="Remove image" onClick={() => setImages(images.filter((_, other) => other !== index))}>
                <img src={`data:${mediaType};base64,${data}`} alt="" />
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder={busy ? "Add to the current turn" : "Ask a question or describe a change"}
          aria-label="Message"
          onInput={(event) => {
            const { value, selectionStart } = event.currentTarget;
            setText(value);
            onPick(undefined);
            void suggest(value, selectionStart);
          }}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const files = event.clipboardData?.files;
            if (files?.length) {
              event.preventDefault();
              void attach(files);
            }
          }}
        />
        <div class="controls">
          <div class="options">
            <button class={`quiet mode-${mode}`} title={modeLabels[mode].hint} onClick={() => onCommand("/mode")}>
              {modeLabels[mode].label}
            </button>
            <button class="quiet" title="Model" onClick={() => onCommand("/model")}>
              {models.find((model) => model.id === state.model)?.name ?? state.model.split("/").at(-1)}
            </button>
            <button class="quiet" title="Effort" onClick={() => onCommand("/effort")}>
              {state.effort}
            </button>
            <button class="quiet" title="Persona" onClick={() => onCommand("/persona")}>
              {personas[state.persona] ?? state.persona}
            </button>
          </div>
          {usage.context > 0 && (
            <button class="quiet" title="Context used before the chat is condensed" onClick={() => onCommand("/usage")}>
              {percent(usage.context, state.compactAt)}
            </button>
          )}
          {busy && !text.trim() ? (
            <button class="send" onClick={stop}>
              Stop
            </button>
          ) : (
            <button class="send primary" disabled={!text.trim() && !images.length} onClick={() => void submit()}>
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
