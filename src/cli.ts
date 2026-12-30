#!/usr/bin/env node
import { spawn } from "node:child_process";
import { text as readAll } from "node:stream/consumers";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { realPath } from "./core/paths.ts";

const usage = `Moth, a coding agent

  moth [message]          Start in the current folder
  moth app                Open the app window
  moth key [provider]     Save an API key from any provider
  moth -p "message"       Print one reply and exit. Reads piped input too

Options
  -c, --continue          Continue the latest chat in this folder
  -r, --resume <id>       Open a chat by id
  -m, --model <id>        Model for this chat
      --effort <level>    low, medium, high, xhigh or max
      --mode <mode>       ask, edit, plan or auto
      --persona <name>    Persona for this chat
      --cwd <folder>      Work in another folder
      --json              With -p, print each step as a line of JSON
      --port <number>     With app, use a fixed port
      --no-open           With app, print the address and do not open a window
  -v, --version
  -h, --help`;

function openWindow(url: string) {
  const [program, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  spawn(program as string, args as string[], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

async function askForKey(): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) return (await readAll(stdin)).trim();
  stdout.write("Paste your API key (it will not show): ");
  stdin.setRawMode(true).setEncoding("utf8").resume();
  let key = "";
  for await (const chunk of stdin as AsyncIterable<string>) {
    for (const char of chunk.replace(/\x1b\[20[01]~/g, "")) {
      if (char === "\r" || char === "\n" || char === "\x03") {
        stdin.setRawMode(false).pause();
        stdout.write("\n");
        return char === "\x03" ? "" : key.trim();
      }
      key = char === "\x7f" ? key.slice(0, -1) : key + char;
    }
  }
  return key.trim();
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      print: { type: "boolean", short: "p" },
      continue: { type: "boolean", short: "c" },
      resume: { type: "string", short: "r" },
      model: { type: "string", short: "m" },
      effort: { type: "string" },
      mode: { type: "string" },
      persona: { type: "string" },
      cwd: { type: "string" },
      json: { type: "boolean" },
      port: { type: "string" },
      "no-open": { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage), 0;
  if (values.version) return console.log(process.env.MOTH_VERSION), 0;
  const cwd = realPath(resolve(values.cwd ?? "."));
  if (!existsSync(cwd)) return console.error(`There is no folder at ${cwd}.`), 1;
  const [command] = positionals;

  if (command === "key" && positionals.length <= 2) {
    const key = await askForKey();
    if (!key) return console.error("No key was saved."), 1;
    const { saveKey } = await import("./core/providers.ts");
    const { name } = saveKey(key, positionals[1]);
    return console.log(`The ${name} key is saved in ~/.moth/credentials.json, readable only by you. Choose a model with /model.`), 0;
  }

  if (command === "app" && positionals.length === 1) {
    const { startServer } = await import("./server/server.ts");
    const server = await startServer({ cwd, port: Number(values.port ?? 0) });
    console.log(`Moth is running at ${server.url}\nThe link signs you in, so do not share it. Press Ctrl+C to stop.`);
    if (!values["no-open"]) openWindow(server.url);
    await new Promise((done) => process.once("SIGINT", done).once("SIGTERM", done));
    server.close();
    return 0;
  }

  const { checkOverrides } = await import("./core/settings.ts");
  const overrides = checkOverrides({ model: values.model, effort: values.effort, mode: values.mode, persona: values.persona });
  const { listChats } = await import("./core/chats.ts");
  const resume = values.resume ?? (values.continue ? listChats(cwd)[0]?.id : undefined);
  const message = positionals.join(" ");
  const options = { cwd, resume, overrides };

  if (values.print) {
    const piped = process.stdin.isTTY ? "" : await readAll(process.stdin);
    const input = [message, piped.trim()].filter(Boolean).join("\n\n");
    if (!input) return console.error('Add a message, for example: moth -p "explain this project"'), 1;
    const { runOnce } = await import("./headless.ts");
    return runOnce(options, input, values.json ?? false);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) return console.error("This needs a terminal. For scripts, use moth -p."), 1;
  const { Tui } = await import("./tui/tui.ts");
  await new Tui(options).run(message);
  return 0;
}

try {
  process.exit(await main());
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
