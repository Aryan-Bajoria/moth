import type { SessionOptions } from "./core/session.ts";
import { Session } from "./core/session.ts";

/** Runs one message to the end and prints the reply, for scripts and pipes. */
export async function runOnce(options: SessionOptions, message: string, json: boolean): Promise<number> {
  const session = new Session(options);
  const finished = new Promise<void>((resolve) => {
    let started = false;
    session.subscribe((event) => {
      if (json && event.type === "commit" && !event.parent) {
        process.stdout.write(`${JSON.stringify(session.items.find(({ id }) => id === event.id))}\n`);
      }
      if (event.type === "add" && event.item.type === "notice" && event.item.tone) {
        process.stderr.write(`${event.item.text}\n`);
      }
      if (event.type !== "state") return;
      started ||= event.state.busy;
      const [ask] = event.state.asks;
      if (ask) {
        const text = "Nobody is here to answer. Work without it, or finish and say what you need.";
        queueMicrotask(() => session.answer(ask.id, { choices: ask.kind === "question" ? [] : ["no"], text }));
      } else if (started && !event.state.busy) resolve();
    });
  });
  process.once("SIGINT", () => session.interrupt());
  session.send(message);
  await finished;
  const last = session.items.at(-1);
  const failed = last?.type === "notice" && Boolean(last.tone);
  const reply = session.items.findLast(({ type }) => type === "text");
  if (json) process.stdout.write(`${JSON.stringify({ type: "result", session: session.id, failed, usage: session.state.usage })}\n`);
  else if (reply?.type === "text") process.stdout.write(`${reply.text}\n`);
  session.close();
  return failed ? 1 : 0;
}
