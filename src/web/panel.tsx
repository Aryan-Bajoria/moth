import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Api } from "../core/app.ts";
import type { FileDiff, Memory, Persona, SkillInfo, View } from "../shared/types.ts";
import { api } from "./api.ts";
import { Markdown } from "./markdown.tsx";
import { Counts, Diff } from "./transcript.tsx";

type Result<Name extends keyof Api> = Awaited<ReturnType<Api[Name]>>;
export type Settings = Result<"settings">;

export const viewNames: Record<View, string> = { changes: "Changes", memory: "Memory", prompt: "System prompt", skills: "Skills", settings: "Settings" };

/** Loads data, and runs actions that return its next version. */
function useData<T>(load: () => Promise<T>, keys: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const run = async (action: () => Promise<T>) => {
    setWorking(true);
    setError("");
    try {
      setData(await action());
      return true;
    } catch (reason) {
      setError((reason as Error).message);
      return false;
    } finally {
      setWorking(false);
    }
  };
  useEffect(() => void run(load), keys);
  const problem = error && (
    <p class="error" role="alert">
      {error}
    </p>
  );
  return { data, run, working, problem };
}

function Changes({ id, busy }: { id: string; busy: boolean }) {
  const { data, problem } = useData<FileDiff[]>(() => api.changes(id), [id, busy]);
  if (!data) return <>{problem}</>;
  if (!data.length) return <p class="muted">Files that Moth edits in this chat show up here. Use /undo to take back its latest edits.</p>;
  return (
    <>
      {data.map((diff) => (
        <details class="file" key={diff.path} open={data.length < 6}>
          <summary>
            <span class="path">{diff.path}</span>
            <Counts {...diff} />
          </summary>
          <Diff {...diff} />
        </details>
      ))}
    </>
  );
}

function MemoryRow({ memory, onSave, onRemove }: { memory: Memory; onSave(text: string): Promise<boolean>; onRemove(): void }) {
  const [draft, setDraft] = useState<string>();
  if (draft !== undefined) {
    return (
      <form
        class="stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await onSave(draft)) setDraft(undefined);
        }}
      >
        <textarea value={draft} rows={3} aria-label="Memory" onInput={(event) => setDraft(event.currentTarget.value)} />
        <div class="actions">
          <button class="primary">Save memory</button>
          <button type="button" onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        </div>
      </form>
    );
  }
  return (
    <div class="memory">
      <p>{memory.text}</p>
      <div class="memory-foot">
        <span class="muted">
          {memory.scope === "all" ? "All projects" : "This project"}, {memory.source === "user" ? "added by you" : "saved by Moth"}
        </span>
        <button class="quiet" onClick={() => setDraft(memory.text)}>
          Edit
        </button>
        <button class="quiet" onClick={onRemove}>
          Delete
        </button>
      </div>
    </div>
  );
}

function MemoryView({ cwd, busy }: { cwd: string; busy: boolean }) {
  const { data, run, working, problem } = useData(() => api.memory(cwd), [cwd, busy]);
  const [text, setText] = useState("");
  const [everywhere, setEverywhere] = useState(false);
  if (!data) return <>{problem}</>;
  const { memories, summary, history } = data;
  const waiting = !summary.written || !history.written;
  return (
    <>
      {problem}
      <section>
        <h3>What the agent gets</h3>
        <p class="muted">A new chat starts with these two summaries. The agent can search the full entries when it needs one.</p>
        <h4>Memory summary</h4>
        <div class="well">{summary.text ? <Markdown text={summary.text} /> : <p class="muted">Empty until you save a memory.</p>}</div>
        <h4>Past chats</h4>
        <div class="well">{history.text ? <Markdown text={history.text} /> : <p class="muted">Empty until a chat in this project has been summarized.</p>}</div>
        {waiting && (
          <div class="actions">
            <button disabled={working} onClick={() => run(() => api.refreshMemory(cwd))}>
              {working ? "Writing summaries" : "Update summaries now"}
            </button>
            <span class="muted">Shortened entries are used until then.</span>
          </div>
        )}
      </section>
      <section>
        <h3>Saved memories</h3>
        <form
          class="stack"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await run(() => api.addMemory(cwd, text, everywhere))) setText("");
          }}
        >
          <textarea value={text} rows={2} placeholder="Something to remember, such as: use pnpm, not npm" aria-label="New memory" onInput={(event) => setText(event.currentTarget.value)} />
          <div class="actions">
            <button class="primary" disabled={!text.trim()}>
              Add memory
            </button>
            <label class="check">
              <input type="checkbox" checked={everywhere} onChange={(event) => setEverywhere(event.currentTarget.checked)} />
              Use in every project
            </label>
          </div>
        </form>
        {memories.map((memory) => (
          <MemoryRow key={memory.id} memory={memory} onSave={(value) => run(() => api.editMemory(cwd, memory.id, value))} onRemove={() => run(() => api.removeMemory(cwd, memory.id))} />
        ))}
      </section>
    </>
  );
}

type Draft = Pick<Persona, "name" | "description" | "body"> & { id?: string; builtIn?: boolean };

function PersonaForm({ draft, onSave, onCancel, onRemove }: { draft: Draft; onSave(draft: Draft): void; onCancel(): void; onRemove?(): void }) {
  const [value, setValue] = useState(draft);
  const edit = (change: Partial<Draft>) => setValue({ ...value, ...change });
  return (
    <form
      class="stack persona-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value);
      }}
    >
      <label>
        Name
        <input required value={value.name} onInput={(event) => edit({ name: event.currentTarget.value })} />
      </label>
      <label>
        Short description
        <input value={value.description} onInput={(event) => edit({ description: event.currentTarget.value })} />
      </label>
      <label>
        Instructions
        <textarea required rows={8} value={value.body} onInput={(event) => edit({ body: event.currentTarget.value })} />
      </label>
      <div class="actions">
        <button class="primary">Save persona</button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {onRemove && (
          <button type="button" class="quiet" onClick={onRemove}>
            Delete persona
          </button>
        )}
      </div>
    </form>
  );
}

function Prompt({ cwd, persona, onPersona }: { cwd: string; persona: string; onPersona(id: string): void }) {
  const { data, run, problem } = useData(() => api.prompt(cwd), [cwd, persona]);
  const [text, setText] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  if (!data) return <>{problem}</>;
  const changed = text !== undefined && text !== data.text;
  const save = async (value: string) => (await run(() => api.savePrompt(cwd, value))) && setText(undefined);
  return (
    <>
      {problem}
      <section>
        <h3>Persona</h3>
        <p class="muted">A persona is added to the prompt below. Switching applies to this chat from your next message.</p>
        {draft ? (
          <PersonaForm
            draft={draft}
            onCancel={() => setDraft(undefined)}
            onSave={async (value) => (await run(() => api.savePersona(cwd, value))) && setDraft(undefined)}
            onRemove={draft.id && !draft.builtIn ? async () => (await run(() => api.removePersona(cwd, draft.id!))) && setDraft(undefined) : undefined}
          />
        ) : (
          <>
            <div class="personas" role="radiogroup" aria-label="Persona">
              {data.personas.map((option) => (
                <div class={option.id === persona ? "persona selected" : "persona"}>
                  <button role="radio" aria-checked={option.id === persona} onClick={() => onPersona(option.id)}>
                    <strong>{option.name}</strong>
                    <span class="hint">{option.description}</span>
                  </button>
                  <button class="quiet" aria-label={`Edit ${option.name}`} onClick={() => setDraft(option)}>
                    Edit
                  </button>
                </div>
              ))}
            </div>
            <div class="actions">
              <button onClick={() => setDraft({ name: "", description: "", body: "" })}>New persona</button>
            </div>
          </>
        )}
      </section>
      <section>
        <h3>System prompt</h3>
        <p class="muted">{data.custom ? "You are using your own version." : "This is the original prompt."} Edits apply to new chats.</p>
        <textarea class="prompt-text" rows={22} value={text ?? data.text} spellcheck={false} aria-label="System prompt" onInput={(event) => setText(event.currentTarget.value)} />
        <div class="actions">
          <button class="primary" disabled={!changed} onClick={() => save(text!)}>
            Save prompt
          </button>
          {changed && <button onClick={() => setText(undefined)}>Discard edits</button>}
          {data.custom && !changed && <button onClick={() => save("")}>Restore original</button>}
        </div>
        <details>
          <summary>See everything a new chat receives</summary>
          <pre class="output from-top">{data.full}</pre>
        </details>
      </section>
    </>
  );
}

const sources = { preset: "Included with Moth", user: "Yours, in ~/.moth/skills", project: "From this project" };

function Skills({ cwd, onCommand }: { cwd: string; onCommand(text: string): void }) {
  const { data, problem } = useData<SkillInfo[]>(() => api.skills(cwd), [cwd]);
  return (
    <>
      {problem}
      <p class="muted">Moth loads a skill when your request fits it. You can also run one yourself.</p>
      {(["project", "user", "preset"] as const).map((source) => {
        const skills = data?.filter((skill) => skill.source === source);
        return skills?.length ? (
          <section key={source}>
            <h3>{sources[source]}</h3>
            {skills.map(({ name, description }) => (
              <div class="skill" key={name}>
                <div>
                  <strong>/{name}</strong>
                  <p class="muted">{description}</p>
                </div>
                <button onClick={() => onCommand(`/${name}`)}>Run</button>
              </div>
            ))}
          </section>
        ) : null;
      })}
      <button onClick={() => onCommand("/new-skill")}>Create a skill</button>
    </>
  );
}

const sourceNames = { saved: "Saved on this computer", environment: "From your shell environment", profile: "From your sign-in profile" };

export function KeyForm({ providers, onSaved }: { providers: Settings["providers"]; onSaved(settings: Settings): void }) {
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      class="key-form"
      onSubmit={async (event) => {
        event.preventDefault();
        try {
          onSaved(await api.saveKey(key, provider));
          setKey("");
          setError("");
        } catch (reason) {
          setError((reason as Error).message);
        }
      }}
    >
      <select aria-label="Provider" value={provider} onChange={(event) => setProvider(event.currentTarget.value)}>
        <option value="">Detect provider</option>
        {providers.map(({ id, name }) => (
          <option value={id}>{name}</option>
        ))}
      </select>
      <input type="password" autocomplete="off" value={key} placeholder="API key" aria-label="API key" onInput={(event) => setKey(event.currentTarget.value)} />
      <button class="primary" disabled={!key.trim()}>
        Save key
      </button>
      {error && <p class="error">{error}</p>}
    </form>
  );
}

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) => (
  <label class="setting">
    <span>
      {label}
      {hint && <span class="hint">{hint}</span>}
    </span>
    {children}
  </label>
);

function SettingsView({ settings, onSettings, onKey }: Pick<Props, "settings" | "onSettings" | "onKey">) {
  const [error, setError] = useState("");
  const save = (change: Partial<Settings>) =>
    api.saveSettings(change).then(
      (next) => {
        setError("");
        onSettings(next);
      },
      (reason: Error) => setError(reason.message),
    );
  return (
    <>
      {error && <p class="error">{error}</p>}
      <section>
        <h3>API keys</h3>
        <p class="muted">Use any provider. Keys stay in ~/.moth, and each one is sent only to its own provider.</p>
        <KeyForm providers={settings.providers} onSaved={onKey} />
        {settings.providers.map(
          ({ id, name, source }) =>
            source && (
              <div class="setting">
                <span>
                  {name}
                  <span class="hint">{sourceNames[source]}</span>
                </span>
                {source === "saved" && (
                  <button class="quiet" onClick={() => void api.removeKey(id).then(onSettings)}>
                    Remove
                  </button>
                )}
              </div>
            ),
        )}
      </section>
      <section>
        <h3>General</h3>
        <Field label="Theme">
          <select value={settings.theme} onChange={(event) => save({ theme: event.currentTarget.value as Settings["theme"] })}>
            <option value="system">Match system</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </Field>
        <Field label="Memory" hint="Summarize chats and give new chats a summary">
          <input type="checkbox" checked={settings.memory} onChange={(event) => save({ memory: event.currentTarget.checked })} />
        </Field>
        <Field label="Web access" hint="Let Claude models search the web and open pages">
          <input type="checkbox" checked={settings.web} onChange={(event) => save({ web: event.currentTarget.checked })} />
        </Field>
        <Field label="Condense chats at" hint="Tokens of context, from 20,000 to 900,000">
          <input type="number" min={20_000} max={900_000} step={10_000} value={settings.compactAt} onChange={(event) => save({ compactAt: event.currentTarget.valueAsNumber })} />
        </Field>
      </section>
      <p class="muted">These apply to new chats. Rules, hooks and MCP servers live in ~/.moth/settings.json.</p>
    </>
  );
}

interface Props {
  view: View;
  id: string;
  cwd: string;
  busy: boolean;
  persona: string;
  settings: Settings;
  onSettings(settings: Settings): void;
  /** A key was added. */
  onKey(settings: Settings): void;
  onCommand(text: string): void;
  onClose(): void;
}

export function Panel({ view, id, cwd, busy, persona, settings, onSettings, onKey, onCommand, onClose }: Props) {
  return (
    <aside class="panel" aria-label={viewNames[view]}>
      <header>
        <h2>{viewNames[view]}</h2>
        <button class="quiet" onClick={onClose}>
          Close
        </button>
      </header>
      <div class="panel-body">
        {view === "changes" && <Changes id={id} busy={busy} />}
        {view === "memory" && <MemoryView cwd={cwd} busy={busy} />}
        {view === "prompt" && <Prompt cwd={cwd} persona={persona} onPersona={(value) => onCommand(`/persona ${value}`)} />}
        {view === "skills" && <Skills cwd={cwd} onCommand={onCommand} />}
        {view === "settings" && <SettingsView settings={settings} onSettings={onSettings} onKey={onKey} />}
      </div>
    </aside>
  );
}
