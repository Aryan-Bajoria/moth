import { tempFolder } from "./setup.ts";
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, test } from "node:test";
import { startServer } from "../src/server/server.ts";

const cwd = tempFolder("project");
const server = await startServer({ cwd });
after(() => server.close());
const { port, searchParams } = new URL(server.url);

/** `fetch` will not send a custom Host header, so this uses the plain client. */
const send = (path: string, { method = "GET", headers = {}, body = "" } = {}) =>
  new Promise<{ status: number; headers: Record<string, any>; body: string }>((resolve, reject) => {
    const call = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: text }));
    });
    call.on("error", reject).end(body);
  });

const signIn = await send(`/?token=${searchParams.get("token")}`);
const cookie = signIn.headers["set-cookie"][0].split(";")[0];
const json = { "content-type": "application/json", cookie };
const call = (method: string, args: unknown[], headers = {}) => send("/api", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ method, args }) });

test("signing in sets a strict cookie and removes the token from the address", () => {
  assert.equal(signIn.status, 303);
  assert.equal(signIn.headers.location, "/");
  assert.match(signIn.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);
});

test("requests without the cookie, or from elsewhere, are refused", async () => {
  assert.equal((await send("/")).status, 401);
  assert.equal((await send("/?token=wrong")).status, 401);
  assert.equal((await call("home", [], { host: "evil.example" })).status, 403);
  assert.equal((await call("home", [], { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("home", [], { "content-type": "text/plain" })).status, 404);
  assert.equal((await call("constructor", [])).status, 404);
  assert.equal((await send("/..%2f..%2fpackage.json", { headers: { cookie } })).status, 404);
});

test("the API key can be saved but not read back", async () => {
  assert.match(JSON.parse((await call("saveKey", ["not-a-key-for-anyone"])).body).error, /does not show which provider/);
  const saved = await call("saveKey", [`sk-ant-secret-value-${"x".repeat(20)}`]);
  assert.equal(JSON.parse(saved.body).providers.find(({ id }: { id: string }) => id === "anthropic").source, "saved");
  for (const method of ["home", "settings"]) assert.doesNotMatch((await call(method, [])).body, /secret-value/);
  await call("removeKey", ["anthropic"]);
});

test("a chat opens, runs commands and reports errors", async () => {
  const { state } = JSON.parse((await call("open", [cwd])).body);
  assert.match(JSON.parse((await call("command", [state.id, "/remember use tabs"])).body).text, /Saved/);
  assert.equal(JSON.parse((await call("memory", [cwd])).body).memories[0].text, "use tabs");
  assert.equal(JSON.parse((await call("command", [state.id, "/model"])).body).pick.options.length, 4);
  assert.deepEqual(JSON.parse((await call("open", ["/no/such/place"])).body), { error: "There is no folder at /no/such/place." });
  assert.match(JSON.parse((await call("open", [cwd, "../../x"])).body).error, /no longer exists/);
});
