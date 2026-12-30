import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Delta = Record<string, unknown>;
export interface ChatReply {
  deltas?: Delta[];
  finish?: string;
  status?: number;
  error?: string;
  /** Ends the stream without a finish reason. */
  drop?: boolean;
  usage?: object | null;
}
export type ChatBody = { model: string; messages: any[]; tools?: any[]; reasoning_effort?: string; stream_options?: object };

/** Speaks enough of the OpenAI chat protocol to stand in for any provider that uses it. */
export async function startFakeChatApi(answer: (body: ChatBody, index: number) => ChatReply, models: object[] = []) {
  const requests: { body: ChatBody; key?: string }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") return void response.end(JSON.stringify({ data: models }));
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as ChatBody;
    requests.push({ body, key: request.headers.authorization });
    const { deltas = [], finish = "stop", status, error, drop, usage = { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 600 } } } = answer(body, requests.length - 1);
    if (status) return void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: error } }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const text = [...deltas.map((delta) => ({ choices: [{ delta }] })), ...(drop ? [] : [{ choices: [{ delta: {}, finish_reason: finish }] }, { choices: [], usage }])]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`)
      .join("");
    // Split at awkward places, as a network would.
    for (let at = 0; at < text.length; at += 37) response.write(text.slice(at, at + 37));
    response.end(drop ? "" : "data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => (server.closeAllConnections(), server.close()) };
}
