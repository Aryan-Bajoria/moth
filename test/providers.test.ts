import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { runCommand } from "../src/core/commands.ts";
import { toChatMessages } from "../src/core/openai.ts";
import { credentialSource, findModel, helperFor, isUsable, listProviders, removeKey, saveKey } from "../src/core/providers.ts";
import { Session } from "../src/core/session.ts";
import { saveSettings } from "../src/core/settings.ts";
import type { MessageParam } from "../src/core/stream.ts";
import { startFakeApi } from "./fake-api.ts";
import { type ChatBody, type ChatReply, startFakeChatApi } from "./fake-chat-api.ts";
import { tempFolder } from "./setup.ts";

let script: (body: ChatBody, index: number) => ChatReply = () => ({ deltas: [{ content: "Done." }] });
const api = await startFakeChatApi((body, index) => script(body, index), [{ id: "coder-large", context_length: 64_000 }, { id: "coder-small" }, { id: "text-embed-1" }]);
const claude = await startFakeApi(() => ({ text: "Claude here." }));
process.env.ANTHROPIC_BASE_URL = claude.url;
after(() => (api.close(), claude.close()));

const call = (id: string, name: string, input: object, extra = {}) => ({ id, function: { name, arguments: JSON.stringify(input) }, ...extra });
let cwd = "";
beforeEach(() => {
  cwd = tempFolder("providers");
  writeFileSync(join(cwd, "a.txt"), "one\n");
  writeFileSync(join(cwd, "b.txt"), "two\n");
  api.requests.length = 0;
  script = () => ({ deltas: [{ content: "Done." }] });
  saveSettings({ memory: false, providers: { acme: { url: api.url, name: "Acme" } } });
  saveKey("acme-secret-key", "acme");
});

async function run(session: Session, text: string) {
  const idle = new Promise<void>((resolve) => {
    const stop = session.subscribe((event) => {
      if (event.type === "state" && !event.state.busy) resolve(stop());
    });
  });
  session.send(text);
  await idle;
}
const open = (model = "acme/coder-large") => new Session({ cwd, overrides: { model, mode: "auto" } });

test("keys go to the provider they belong to", () => {
  const tail = "x".repeat(24);
  const cases = { [`sk-ant-${tail}`]: "anthropic", [`sk-proj-${tail}`]: "openai", [`sk-or-v1-${tail}`]: "openrouter", [`AIza${tail}`]: "gemini", [`gsk_${tail}`]: "groq", [`xai-${tail}`]: "xai" };
  for (const [key, id] of Object.entries(cases)) {
    assert.equal(saveKey(key).id, id);
    assert.equal(credentialSource(listProviders().find((provider) => provider.id === id)!), "saved");
    removeKey(id);
  }
  assert.throws(() => saveKey(`sk-${tail}`), /Name one of/);
  assert.equal(saveKey(`sk-${tail}`, "deepseek").id, "deepseek");
  removeKey("deepseek");
  assert.throws(() => saveKey(`sk-ant-${tail}`, "openai"), /key for Anthropic/);
  assert.throws(() => saveKey(tail, "nobody"), /no provider called nobody/);
});

test("model ids name their provider, and summaries stay with it", () => {
  assert.equal(findModel("claude-opus-5-6").provider?.id, "anthropic");
  assert.equal(findModel("openrouter/a/b").model, "a/b");
  assert.equal(findModel("nobody/x").provider, undefined);
  assert.equal(isUsable("acme/x"), true);
  assert.equal(isUsable("mistral/x"), false);
  assert.equal(helperFor("acme/x", "claude-haiku-5-5"), "acme/x");
  assert.equal(helperFor("claude-opus-5-6", "claude-haiku-5-5"), "claude-haiku-5-5");
});

test("another provider's model reads, edits and finishes a task", async () => {
  script = (_, index) =>
    [
      { deltas: [{ reasoning_content: "Look first." }, { content: "Reading both." }, { tool_calls: [{ index: 0, ...call("c1", "read", { path: "a.txt" }) }] }, { tool_calls: [{ index: 0, ...call("c2", "read", { path: "b.txt" }) }] }], finish: "stop" },
      { deltas: [{ tool_calls: [{ index: 0, id: "c:3", function: { name: "edit", arguments: '{"path":"a.txt","old":"one",' }, extra_content: { google: { thought_signature: "sig" } } }] }, { tool_calls: [{ index: 0, function: { arguments: '"new":"three"}' } }] }], finish: "tool_calls" },
      { deltas: [{ content: "Changed a.txt." }] },
    ][index]!;
  const session = open();
  await run(session, "Change one to three");
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "three\n");
  const last = session.items.at(-1);
  assert.equal(last?.type === "text" && last.text, "Changed a.txt.");

  const [first, second, third] = api.requests;
  assert.equal(first!.key, "Bearer acme-secret-key");
  assert.equal(first!.body.model, "coder-large");
  assert.equal(first!.body.messages[0].role, "system");
  assert.ok(first!.body.tools!.every((tool) => tool.type === "function" && tool.function.name.length <= 64));
  assert.deepEqual(second!.body.messages.slice(-3).map(({ role, tool_call_id }) => [role, tool_call_id]), [["assistant", undefined], ["tool", "c1"], ["tool", "c2"]]);
  const sent = third!.body.messages.at(-2);
  assert.equal(sent.tool_calls[0].id, "c_3");
  assert.deepEqual(sent.tool_calls[0].extra_content, { google: { thought_signature: "sig" } });
  assert.equal(third!.body.messages.at(-1).tool_call_id, "c_3");
  assert.equal(session.state.usage.cached, 1800);
  session.close();
});

test("a chat can move between providers and be reopened", async () => {
  script = (_, index) => (index === 0 ? { deltas: [{ tool_calls: [{ index: 0, ...call("c1", "read", { path: "a.txt" }) }] }], finish: "tool_calls" } : { deltas: [{ content: "It says one." }] });
  const session = open();
  await run(session, "Read a.txt");
  session.setModel({ model: "claude-opus-5-6" });
  await run(session, "And now?");
  const history = claude.requests.at(-1)!.messages;
  assert.ok(history.every((message) => !("raw" in message)));
  assert.equal(history.find(({ role }) => role === "assistant")!.content[0].type, "tool_use");
  session.close();

  const again = new Session({ cwd, resume: session.id });
  again.setModel({ model: "acme/coder-large" });
  await run(again, "Back again");
  const sent = api.requests.at(-1)!.body.messages;
  assert.ok(sent.some(({ content }) => content === "Claude here."));
  assert.equal(sent.filter(({ role }) => role === "system").length, 1);
  again.close();
});

test("optional settings a model refuses are dropped and stay dropped", async () => {
  script = (body) => (body.reasoning_effort ? { status: 400, error: "Unsupported parameter: reasoning_effort" } : { deltas: [{ content: "Fine." }] });
  const session = open("acme/coder-small");
  await run(session, "Hi");
  await run(session, "Again");
  assert.deepEqual(api.requests.map(({ body }) => Boolean(body.reasoning_effort)), [true, false, false]);
  assert.ok(api.requests[2]!.body.stream_options);
  session.close();
});

test("a broken stream is retried, and errors explain themselves", async () => {
  script = (_, index) => (index === 0 ? { deltas: [{ content: "Hal" }], drop: true } : { deltas: [{ content: "Whole." }] });
  const session = open();
  await run(session, "Hi");
  assert.deepEqual(session.items.filter(({ type }) => type === "text").map((item) => item.type === "text" && item.text), ["Whole."]);
  const failures: [ChatReply, RegExp][] = [
    [{ status: 401, error: "bad key" }, /key was rejected/],
    [{ status: 402, error: "no credit" }, /out of credit/],
    [{ status: 400, error: "context too long" }, /context too long/],
  ];
  for (const [reply, expected] of failures) {
    script = () => reply;
    await run(session, "Hi");
    const last = session.items.at(-1);
    assert.match(last?.type === "notice" ? last.text : "", expected);
  }
  session.setModel({ model: "mistral/some-model" });
  await run(session, "Hi");
  const last = session.items.at(-1);
  assert.match(last?.type === "notice" ? last.text : "", /No API key is set for Mistral/);
  session.close();
});

test("/model lists what the keys can reach and searches it", async () => {
  const session = open("claude-opus-5-6");
  const all = await runCommand(session, "/model");
  const labels = all!.pick!.options.map(({ label }) => label);
  assert.ok(labels.includes("Opus 5.6") && labels.includes("coder-large") && !labels.includes("text-embed-1"));
  assert.equal((await runCommand(session, "/model coder"))!.pick!.options.length, 2);
  await runCommand(session, "/model coder large");
  assert.equal(session.state.model, "acme/coder-large");
  assert.equal(session.state.compactAt, 51_200);
  assert.match((await runCommand(session, "/model nothing-like-it"))!.text!, /No model matches/);
  await runCommand(session, "/model acme/unlisted");
  assert.equal(session.state.model, "acme/unlisted");
  session.close();
});

test("images from tools and notes from Moth reach other models", () => {
  const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: "AAAA" } };
  const messages: MessageParam[] = [
    { role: "user", content: "Look" },
    { role: "system", content: "Plan mode is on." },
    { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t1", name: "read", input: { path: "x.png" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [image] }] },
  ];
  const [user, assistant, tool, picture] = toChatMessages(messages, "acme");
  assert.deepEqual(user, { role: "user", content: "Look\nPlan mode is on." });
  assert.deepEqual(Object.keys(assistant!), ["role", "content", "tool_calls"]);
  assert.equal(tool!.role, "tool");
  assert.equal(Array.isArray(picture!.content) && picture!.content[0]!.type, "image_url");
});
