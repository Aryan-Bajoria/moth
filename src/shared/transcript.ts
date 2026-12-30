import type { Ask, Item, SessionEvent, ToolItem } from "./types.ts";

const replace = (items: Item[], id: string, change: (item: Item) => Item): Item[] => {
  const index = items.findLastIndex((item) => item.id === id);
  return index < 0 ? items : items.with(index, change(items[index]!));
};

/** Applies an event without mutating, so unchanged items keep their identity. */
export function reduce(items: Item[], event: SessionEvent): Item[] {
  if (event.type === "state" || event.type === "commit") return items;
  if (event.parent) {
    const { parent, ...inner } = event;
    return replace(items, parent, (item) => ({
      ...(item as ToolItem),
      children: reduce((item as ToolItem).children ?? [], inner),
    }));
  }
  switch (event.type) {
    case "add":
      return [...items, event.item];
    case "drop":
      return items.filter((item) => item.id !== event.id);
    case "append":
      return replace(items, event.id, (item) => ({ ...item, text: item.text + event.text }));
    case "set":
      return replace(items, event.id, (item) => ({ ...item, ...event.change }) as Item);
  }
}

/** The ask panel already shows a call that is waiting for approval, so the transcript leaves it out. */
export const isWaiting = (item: Item, ask: Ask | undefined) => item.type === "tool" && item.status === "running" && item.title === ask?.title;

export const askDetail = ({ title, detail }: Ask) => (detail && !title.endsWith(detail) ? detail : undefined);
