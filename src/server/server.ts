import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Api, Sessions, createApi } from "../core/app.ts";
import { listAllChats } from "../core/chats.ts";
import { explainError } from "../core/client.ts";
import type { SessionEvent } from "../shared/types.ts";

const maxBody = 40_000_000;
const flushEvery = 32;
const cookieName = "moth";
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
const securityHeaders = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const web = join(dirname(fileURLToPath(import.meta.url)), "web");

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > maxBody) throw new Error("The request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json", ...securityHeaders }).end(JSON.stringify(value ?? null));
}

async function sendFile(response: ServerResponse, path: string) {
  const name = path === "/" ? "index.html" : path.slice(1);
  if (!/^[\w.-]+$/.test(name)) return void response.writeHead(404).end();
  try {
    const body = await readFile(join(web, name));
    const type = types[extname(name)] ?? "application/octet-stream";
    response.writeHead(200, { "Content-Type": type, "Cache-Control": extname(name) === ".woff2" ? "max-age=31536000, immutable" : "no-cache", ...securityHeaders }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}

/** Sends a chat's events in small batches, joining text that streams into the same item. */
function streamEvents(response: ServerResponse, sessions: Sessions, id: string) {
  const session = sessions.get(id);
  response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", ...securityHeaders });
  let waiting: SessionEvent[] = [];
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    response.write(`data: ${JSON.stringify(waiting)}\n\n`);
    waiting = [];
  };
  response.write(`event: snapshot\ndata: ${JSON.stringify({ state: session.state, items: session.items })}\n\n`);
  const stop = session.subscribe((event) => {
    const last = waiting.at(-1);
    if (event.type === "commit") return;
    if (event.type === "append" && last?.type === "append" && last.id === event.id) waiting[waiting.length - 1] = { ...last, text: last.text + event.text };
    else if (event.type === "state" && last?.type === "state") waiting[waiting.length - 1] = event;
    else waiting.push(event);
    timer ??= setTimeout(flush, flushEvery);
  });
  const beat = setInterval(() => response.write(": beat\n\n"), 25_000);
  response.on("close", () => {
    stop();
    clearInterval(beat);
    clearTimeout(timer);
  });
}

const latestFolder = () => listAllChats().find((chat) => existsSync(chat.cwd))?.cwd ?? homedir();

export interface RunningServer {
  /** Includes the token that signs the browser in. */
  url: string;
  close(): void;
}

/**
 * Serves the app to this computer only. This process can run commands, so a request needs the
 * secret cookie, a loopback Host header (against DNS rebinding) and a matching Origin.
 */
export async function startServer({ cwd = latestFolder(), port = 0 }: { cwd?: string; port?: number } = {}): Promise<RunningServer> {
  const token = randomBytes(32).toString("base64url");
  const sessions = new Sessions();
  const api = createApi(sessions, cwd);
  let hosts: string[] = [];

  const isToken = (value: string | null | undefined) => {
    const given = Buffer.from(value ?? "");
    const wanted = Buffer.from(token);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  };
  const cookieOf = (request: IncomingMessage) =>
    request.headers.cookie?.split("; ").find((part) => part.startsWith(`${cookieName}-${hosts[0]!.split(":")[1]}=`))?.split("=")[1];

  const server = createServer(async (request, response) => {
    const { host = "", origin } = request.headers;
    if (!hosts.includes(host) || (origin && !hosts.some((known) => origin === `http://${known}`))) return void response.writeHead(403).end();
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (isToken(url.searchParams.get("token"))) {
      const cookie = `${cookieName}-${url.port}=${token}; HttpOnly; SameSite=Strict; Path=/`;
      return void response.writeHead(303, { "Set-Cookie": cookie, Location: "/" }).end();
    }
    if (!isToken(cookieOf(request))) return void response.writeHead(401, { "Content-Type": "text/plain" }).end("Open Moth from the terminal with `moth app` to sign in.");
    try {
      if (request.method === "GET" && url.pathname === "/events") return streamEvents(response, sessions, url.searchParams.get("id") ?? "");
      if (request.method === "GET") return await sendFile(response, url.pathname);
      if (request.method !== "POST" || url.pathname !== "/api" || !request.headers["content-type"]?.startsWith("application/json")) return void response.writeHead(404).end();
      const { method, args } = JSON.parse(await readBody(request)) as { method: keyof Api; args: unknown[] };
      if (!Object.hasOwn(api, method)) return sendJson(response, 404, { error: "Unknown method." });
      sendJson(response, 200, await (api[method] as (...values: unknown[]) => unknown)(...args));
    } catch (error) {
      if (response.headersSent) response.end();
      else sendJson(response, 400, { error: await explainError(error) });
    }
  });

  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const { port: actual } = server.address() as AddressInfo;
  hosts = [`127.0.0.1:${actual}`, `localhost:${actual}`];
  return {
    url: `http://127.0.0.1:${actual}/?token=${token}`,
    close() {
      sessions.closeAll();
      server.closeAllConnections();
      server.close();
    },
  };
}
