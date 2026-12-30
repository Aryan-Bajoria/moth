import { useEffect, useState } from "preact/hooks";
import { ago } from "../shared/format.ts";
import type { SessionInfo, View } from "../shared/types.ts";
import { api } from "./api.ts";
import { Moth } from "./moth.tsx";
import { viewNames } from "./panel.tsx";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const views = Object.keys(viewNames) as View[];

function FolderForm({ home, onOpen, onCancel }: { home: string; onOpen(cwd: string): void; onCancel?(): void }) {
  const [path, setPath] = useState("~/");
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void api.folders(path, home).then((found) => current && setFolders(found));
    return () => {
      current = false;
    };
  }, [path]);
  return (
    <form
      class="folder-form"
      onSubmit={(event) => {
        event.preventDefault();
        onOpen(path);
      }}
    >
      <label>
        Project folder
        <input autofocus value={path} list="folders" spellcheck={false} onInput={(event) => setPath(event.currentTarget.value)} />
      </label>
      <datalist id="folders">
        {folders.map((folder) => (
          <option value={folder} />
        ))}
      </datalist>
      <div class="actions">
        <button class="primary">Open folder</button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

interface Props {
  chats: SessionInfo[];
  cwd: string;
  current: string;
  home: string;
  view?: View;
  onNew(cwd: string): void;
  onOpen(chat: SessionInfo): void;
  onRemove(chat: SessionInfo): void;
  onView(view: View): void;
}

export function Sidebar({ chats, cwd, current, home, view, onNew, onOpen, onRemove, onView }: Props) {
  const [choosing, setChoosing] = useState(false);
  const projects = Object.entries(Object.groupBy(chats, (chat) => chat.cwd)) as [string, SessionInfo[]][];
  if (!projects.some(([path]) => path === cwd)) projects.unshift([cwd, []]);
  return (
    <nav class="sidebar" aria-label="Chats">
      <div class="brand">
        <Moth scale={2} pose="open" />
        <strong>Moth</strong>
      </div>
      <button class="new" onClick={() => onNew(cwd)}>
        New chat
      </button>
      <div class="projects">
        {projects.map(([path, entries]) => (
          <section key={path}>
            <h2 title={path}>
              <span>{folderName(path)}</span>
              {path !== cwd && (
                <button class="quiet" onClick={() => onNew(path)} aria-label={`New chat in ${folderName(path)}`}>
                  New
                </button>
              )}
            </h2>
            <ul>
              {entries.map((chat) => (
                <li class={chat.id === current ? "current" : ""} key={chat.id}>
                  <button onClick={() => onOpen(chat)} aria-current={chat.id === current ? "page" : undefined}>
                    <span class="chat-title">{chat.title}</span>
                    <span class="muted">{ago(chat.updated)}</span>
                  </button>
                  <button class="quiet remove" aria-label={`Delete ${chat.title}`} onClick={() => confirm(`Delete "${chat.title}"? This cannot be undone.`) && onRemove(chat)}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {choosing ? (
          <FolderForm
            home={home}
            onCancel={() => setChoosing(false)}
            onOpen={(path) => {
              setChoosing(false);
              onNew(path);
            }}
          />
        ) : (
          <button class="quiet" onClick={() => setChoosing(true)}>
            Open another folder
          </button>
        )}
      </div>
      <ul class="views">
        {views.map((name) => (
          <li>
            <button class={name === view ? "selected" : ""} aria-pressed={name === view} onClick={() => onView(name)}>
              {viewNames[name]}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
