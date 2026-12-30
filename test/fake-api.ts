import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Reply {
  text?: string;
  thinking?: string;
  tools?: { name: string; input: unknown }[];
  stop?: string;
  /** Milliseconds between chunks. */
  pace?: number;
  /** Closes the connection partway through. */
  drop?: boolean;
  status?: number;
}
export type Body = { model: string; system: any; messages: { role: string; content: any }[]; tools?: { name: string }[] };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Speaks enough of the Messages streaming protocol to drive the real SDK. */
export async function startFakeApi(answer: (body: Body, index: number) => Reply) {
  const requests: Body[] = [];
  let calls = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Body;
    requests.push(body);
    const { text, thinking, tools = [], stop, pace = 0, drop, status } = answer(body, requests.length - 1);
    if (status) {
      response.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
      return void response.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "test failure" } }));
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: { type: string } & Record<string, unknown>) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const usage = { input_tokens: 200, output_tokens: 1, cache_read_input_tokens: 8000, cache_creation_input_tokens: 0 };
    send({ type: "message_start", message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    let index = 0;
    const block = async (start: object, deltas: object[]) => {
      send({ type: "content_block_start", index, content_block: start });
      for (const delta of deltas) {
        if (response.destroyed) return;
        send({ type: "content_block_delta", index, delta });
        if (pace) await wait(pace);
      }
      send({ type: "content_block_stop", index: index++ });
    };
    if (thinking) await block({ type: "thinking", thinking: "", signature: "" }, [{ type: "thinking_delta", thinking }, { type: "signature_delta", signature: "sig" }]);
    if (text) await block({ type: "text", text: "" }, (text.match(/[\s\S]{1,12}/g) ?? []).map((part) => ({ type: "text_delta", text: part })));
    if (drop) return void response.destroy();
    for (const { name, input } of tools) {
      const json = JSON.stringify(input);
      const parts = [json.slice(0, json.length / 2), json.slice(json.length / 2)];
      await block({ type: "tool_use", id: `toolu_${++calls}`, name, input: {} }, parts.map((partial_json) => ({ type: "input_json_delta", partial_json })));
    }
    send({ type: "message_delta", delta: { stop_reason: stop ?? (tools.length ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 120 } });
    send({ type: "message_stop" });
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
