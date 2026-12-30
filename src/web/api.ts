import type { Api } from "../core/app.ts";

type Remote = { [Name in keyof Api]: (...args: Parameters<Api[Name]>) => Promise<Awaited<ReturnType<Api[Name]>>> };

async function call(method: string, args: unknown[]) {
  const response = await fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method, args }),
  }).catch(() => {
    throw new Error("Moth is not running any more. Start it again, then reload.");
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

export const api = new Proxy({} as Remote, { get: (_, method: string) => (...args: unknown[]) => call(method, args) });
