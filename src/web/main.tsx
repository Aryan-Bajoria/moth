import { render } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { reduce } from "../shared/transcript.ts";
import type { Answer, Item, SessionEvent, SessionInfo, SessionState, View } from "../shared/types.ts";
import type { Api } from "../core/app.ts";
import { api } from "./api.ts";
import { Composer, type Pick } from "./composer.tsx";
import { Markdown } from "./markdown.tsx";
import { Moth } from "./moth.tsx";
import { KeyForm, Panel } from "./panel.tsx";
import { Sidebar } from "./sidebar.tsx";
import { Transcript } from "./transcript.tsx";
import "./style.css";

type Home = ReturnType<Api["home"]>;
interface Chat {
  state: SessionState;
  items: Item[];
}

const lastChat = "moth:last";

function applyEvents(chat: Chat, events: SessionEvent[]): Chat {
  let { state, items } = chat;
  for (const event of events) {
    if (event.type === "state") state = event.state;
    else items = reduce(items, event);
  }
  return { state, items };
}

/** Follows one chat. The browser reconnects by itself, and each connection starts with a full copy. */
function useChat(id: string | undefined) {
  const [chat, setChat] = useState<Chat>();
  useEffect(() => {
    if (!id) return;
    const source = new EventSource(`/events?id=${id}`);
    source.addEventListener("snapshot", (event) => setChat(JSON.parse((event as MessageEvent<string>).data)));
    source.onmessage = (event: MessageEvent<string>) => setChat((current) => current && applyEvents(current, JSON.parse(event.data)));
    return () => source.close();
  }, [id]);
  return chat?.state.id === id ? chat : undefined;
}

function Welcome({ cwd, providers, onKey }: { cwd: string; providers: Home["settings"]["providers"]; onKey(settings: Home["settings"]): void }) {
  const [flying, setFlying] = useState(false);
  return (
    <div class="welcome">
      <div onMouseEnter={() => setFlying(true)} onMouseLeave={() => setFlying(false)}>
        <Moth scale={10} pose="open" flying={flying} />
      </div>
      <h1>What should we work on?</h1>
      <p class="muted path">{cwd}</p>
      {!providers.some(({ source }) => source) && (
        <div class="setup">
          <p>Add an API key to start. Use one from Anthropic, OpenAI, Google, OpenRouter or any other provider. It stays on this computer.</p>
          <KeyForm providers={providers} onSaved={onKey} />
        </div>
      )}
    </div>
  );
}

function App() {
  const [home, setHome] = useState<Home>();
  const [chats, setChats] = useState<SessionInfo[]>([]);
  const [personas, setPersonas] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState<{ id: string; cwd: string }>();
  const [view, setView] = useState<View>();
  const [menu, setMenu] = useState(false);
  const [pick, setPick] = useState<Pick>();
  const [notice, setNotice] = useState("");
  const chat = useChat(current?.id);
  const { busy, title, persona } = chat?.state ?? { busy: false, title: "", persona: "" };

  const open = useCallback(async (cwd: string, resume?: string) => {
    const { state } = await api.open(cwd, resume);
    setCurrent((previous) => {
      if (previous && previous.id !== state.id) void api.leave(previous.id);
      return { id: state.id, cwd: state.cwd };
    });
    setPick(undefined);
    setNotice("");
    setMenu(false);
    sessionStorage.setItem(lastChat, JSON.stringify({ id: state.id, cwd: state.cwd }));
  }, []);
  const attempt = (action: Promise<unknown>) => action.catch((error: Error) => setNotice(error.message));

  useEffect(() => {
    void attempt(
      api.home().then(async (loaded) => {
        setHome(loaded);
        setChats(loaded.chats);
        const last = JSON.parse(sessionStorage.getItem(lastChat) ?? "null") as { id: string; cwd: string } | null;
        const reopened = last && (await open(last.cwd, last.id).then(() => true, () => false));
        if (!reopened) await open(loaded.cwd);
      }),
    );
  }, []);
  useEffect(() => void attempt(api.chats().then(setChats)), [busy, title]);
  useEffect(() => {
    if (current) void attempt(api.prompt(current.cwd).then(({ personas: list }) => setPersonas(Object.fromEntries(list.map(({ id, name }) => [id, name])))));
  }, [current?.cwd, persona, view]);
  useEffect(() => {
    document.title = chat?.items.length ? `${title} - Moth` : "Moth";
  }, [title, chat?.items.length]);
  const theme = home?.settings.theme ?? "system";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  if (!home || !current || !chat) return notice ? <p class="error boot">{notice}</p> : null;

  const command = async (text: string) => {
    setNotice("");
    const result = await api.command(current.id, text);
    if (!result) return;
    if (result.prompt) await api.send(current.id, result.prompt, []);
    if (result.open) await open(current.cwd, result.open === "new" ? undefined : result.open);
    if (result.view) setView(result.view);
    setPick(result.pick);
    if (result.text && !result.view) setNotice(result.text);
  };
  const saveSettings = (settings: Home["settings"]) => setHome({ ...home, settings });
  const saveKeySettings = (settings: Home["settings"]) => {
    saveSettings(settings);
    if (!settings.ready) void attempt(command("/model"));
  };
  const remove = async (gone: SessionInfo) => {
    await api.removeChat(gone.cwd, gone.id);
    setChats(await api.chats());
    if (gone.id === current.id) await open(gone.cwd);
  };
  const empty = !chat.items.length && !busy;

  return (
    <div class={`app ${menu ? "menu-open" : ""} ${view ? "with-panel" : ""}`}>
      <Sidebar
        chats={chats}
        cwd={current.cwd}
        current={current.id}
        home={home.cwd}
        view={view}
        onNew={(cwd) => attempt(open(cwd))}
        onOpen={(next) => attempt(open(next.cwd, next.id))}
        onRemove={(gone) => attempt(remove(gone))}
        onView={(next) => {
          setView(next === view ? undefined : next);
          setMenu(false);
        }}
      />
      {menu && <button class="scrim" aria-label="Close menu" onClick={() => setMenu(false)} />}
      <main>
        <header class="top">
          <button class="quiet menu-button" onClick={() => setMenu(true)}>
            Menu
          </button>
          <span class="top-title">{empty ? "" : title}</span>
        </header>
        {empty ? (
          <Welcome cwd={current.cwd} providers={home.settings.providers} onKey={saveKeySettings} />
        ) : (
          <Transcript key={current.id} items={chat.items} state={chat.state} onAnswer={(ask: string, answer: Answer) => attempt(api.answer(current.id, ask, answer))} />
        )}
        {notice && (
          <div class="column reply" role="status">
            <Markdown text={notice} />
            <button class="quiet" onClick={() => setNotice("")}>
              Dismiss
            </button>
          </div>
        )}
        <Composer key={current.id} state={chat.state} models={home.models} personas={personas} pick={pick} onPick={setPick} onCommand={(text) => attempt(command(text))} />
      </main>
      {view && (
        <Panel
          view={view}
          id={current.id}
          cwd={current.cwd}
          busy={busy}
          persona={persona}
          settings={home.settings}
          onSettings={saveSettings}
          onKey={saveKeySettings}
          onCommand={(text) => attempt(command(text))}
          onClose={() => setView(undefined)}
        />
      )}
    </div>
  );
}

render(<App />, document.body);
