export const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);

export const money = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

export const duration = (ms: number) => {
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
};

export const ago = (time: number, now = Date.now()) => {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 60 / 24)}d`;
};

export const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

export const firstLine = (text: string) => text.trimStart().split("\n", 1)[0]!;

export const percent = (part: number, whole: number) => `${Math.min(100, Math.round((part / whole) * 100))}%`;

export const modeLabels = {
  ask: { label: "Ask first", hint: "Asks before edits and commands" },
  edit: { label: "Accept edits", hint: "Edits project files freely, asks before commands" },
  plan: { label: "Plan", hint: "Reads only, then proposes a plan" },
  auto: { label: "Auto", hint: "Never asks. Deny rules still apply" },
} as const;
