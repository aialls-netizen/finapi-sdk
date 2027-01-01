import test from "node:test";
import assert from "node:assert/strict";
import worker from "../index.js";

const EDGE_ENV = () => ({ DB: {} }); // edge-native mode, dummy DB for routes that never query it
const CTX = { waitUntil() {} };

function req(path, init = {}) {
  return new Request("https://worker.test" + path, init);
}

function jsonPost(path, payload, headers = {}) {
  return req(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

function memoryKv() {
  const store = new Map();
  let puts = 0;
  return {
    puts: () => puts,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { puts++; store.set(k, String(v)); },
  };
}

test("GET /healthz reports ok and mode with CORS header", async () => {
  const r1 = await worker.fetch(req("/healthz"), EDGE_ENV(), CTX);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("Access-Control-Allow-Origin"), "*");
  const b1 = await r1.json();
  assert.equal(b1.status, "ok");
  assert.equal(b1.mode, "edge-native");

  const r2 = await worker.fetch(req("/healthz"), { ORIGIN_URL: "https://origin.internal", EDGE_NATIVE: "false" }, CTX);
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).mode, "origin-proxy");
});

test("OPTIONS preflight returns 204 and allows X-API-Key", async () => {
  const r = await worker.fetch(req("/api/quote", { method: "OPTIONS" }), EDGE_ENV(), CTX);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
  assert.ok(r.headers.get("Access-Control-Allow-Headers").includes("X-API-Key"));
});

test("/v1/admin/* stays hard-blocked even with a valid admin token", async () => {
  const env = { ...EDGE_ENV(), ORDER_ADMIN_TOKEN: "secret-token", FINAPI_ORDERS: memoryKv() };
  for (const method of ["GET", "POST"]) {
    const r = await worker.fetch(req("/v1/admin/keys", { method, headers: { Authorization: "Bearer secret-token" } }), env, CTX);
    assert.equal(r.status, 404);
  }
});

test("/internal endpoints reject missing or wrong Bearer tokens before touching storage", async () => {
  const env = { ...EDGE_ENV(), ORDER_ADMIN_TOKEN: "correct-horse" }; // no FINAPI_ORDERS / usable DB on purpose
  for (const auth of [undefined, "Bearer wrong-token", "correct-horse"]) {
    const headers = auth ? { Authorization: auth } : {};
    const r1 = await worker.fetch(req("/internal/orders", { headers }), env, CTX);
    assert.equal(r1.status, 401);
    const r2 = await worker.fetch(jsonPost("/internal/keys", { credits: 1 }, headers), env, CTX);
    assert.equal(r2.status, 401);
  }
});

test("MCP public discovery: initialize, notifications and tools/list need no API key", async () => {
  const env = EDGE_ENV();

  const initRes = await worker.fetch(jsonPost("/mcp", {
    jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" },
  }), env, CTX);
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get("Cache-Control"), "no-store");
  const initBody = await initRes.json();
  assert.equal(initBody.result.protocolVersion, "2025-06-18");
  assert.equal(initBody.result.serverInfo.name, "FinAPI");
  assert.ok(initBody.result.capabilities.tools);

  const notif = await worker.fetch(jsonPost("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }), env, CTX);
  assert.equal(notif.status, 202);

  const listRes = await worker.fetch(jsonPost("/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" }), env, CTX);
  assert.equal(listRes.status, 200);
  const tools = (await listRes.json()).result.tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_history", "get_quote"]);
  for (const t of tools) {
    assert.deepEqual(t.inputSchema.required, ["symbol"]);
  }
});

test("MCP transport and JSON-RPC error handling on public surface", async () => {
  const env = EDGE_ENV();
  const getRes = await worker.fetch(req("/mcp"), env, CTX);
  assert.equal(getRes.status, 405);
  assert.equal((await getRes.json()).error.code, -32000);

  const badJson = await worker.fetch(jsonPost("/mcp", "{not json"), env, CTX);
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, -32700);
});

test("MCP guest restrictions: non-quote tools and non-tools methods without a key are rejected", async () => {
  const env = EDGE_ENV();

  // get_history is not part of the guest trial (no DB call should be needed).
  const hist = await worker.fetch(jsonPost("/mcp", {
    jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_history", arguments: { symbol: "BTCUSDT" } },
  }), env, CTX);
  assert.equal(hist.status, 200);
  const histBody = await hist.json();
  assert.equal(histBody.result.isError, true);
  assert.match(histBody.result.content[0].text, /get_quote/);

  // Non-tools/call RPC methods require an API key.
  const resources = await worker.fetch(jsonPost("/mcp", { jsonrpc: "2.0", id: 4, method: "resources/list" }), env, CTX);
  assert.equal(resources.status, 401);
  assert.equal((await resources.json()).error.code, -32001);

  // Empty symbol on guest get_quote is rejected before any DB or upstream fetch.
  const emptySym = await worker.fetch(jsonPost("/mcp", {
    jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_quote", arguments: { symbol: "   " } },
  }), env, CTX);
  assert.equal(emptySym.status, 200);
  assert.equal((await emptySym.json()).result.isError, true);
});

test("/v1/orders/submit validates method, JSON, pack, txid and email before KV writes", async () => {
  const kv = memoryKv();
  const env = { ...EDGE_ENV(), FINAPI_ORDERS: kv };

  const wrongMethod = await worker.fetch(req("/v1/orders/submit"), env, CTX);
  assert.equal(wrongMethod.status, 405);

  const badJson = await worker.fetch(jsonPost("/v1/orders/submit", "{broken"), env, CTX);
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, "bad_json");

  const cases = [
    [{ pack: "free_0", txid: "8AB12345CD6789012", contact: "buyer@example.com" }, "invalid_pack"],
    [{ pack: "starter_9", txid: "short", contact: "buyer@example.com" }, "invalid_txid"],
    [{ pack: "starter_9", txid: "bad txid with spaces and chars!", contact: "buyer@example.com" }, "invalid_txid"],
    [{ pack: "starter_9", txid: "8AB12345CD6789012", contact: "not-an-email" }, "invalid_contact"],
  ];
  for (const [payload, expectedErr] of cases) {
    const r = await worker.fetch(jsonPost("/v1/orders/submit", payload), env, CTX);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, expectedErr);
  }
  assert.equal(kv.puts(), 0, "no KV writes should happen on invalid input");
});

test("/v1/orders/submit deduplicates a transaction ID case-insensitively", async () => {
  const kv = memoryKv();
  const env = { ...EDGE_ENV(), FINAPI_ORDERS: kv };
  const payload = { pack: "starter_9", txid: "8ab12345cd6789012", contact: "buyer@example.com" };

  const r1 = await worker.fetch(jsonPost("/v1/orders/submit", payload), env, CTX);
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.ok, true);
  assert.ok(b1.order_ref);
  assert.equal(kv.puts(), 2); // tx:<TXID> dedupe record + order: index record

  const r2 = await worker.fetch(jsonPost("/v1/orders/submit", { ...payload, txid: payload.txid.toUpperCase() }), env, CTX);
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.duplicate, true);
  assert.equal(b2.order_ref, b1.order_ref);
  assert.equal(kv.puts(), 2, "duplicate submission must not write new records");
});

test("origin-proxy mode requires an API key and strips api_key query param on upstream fetch", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ proxied: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const env = {
    ORIGIN_URL: "https://origin.internal",
    EDGE_NATIVE: "false",
    ORIGIN_SECRET: "origin-secret-value",
    STRICT_EDGE_KEY_CHECK: "true",
    BOOTSTRAP_KEYS: "valid-key",
  };

  // Unauthenticated market request fails closed without calling origin.
  const unauth = await worker.fetch(req("/api/quote?symbol=EURUSD"), env, CTX);
  assert.equal(unauth.status, 401);
  assert.equal(calls.length, 0);

  // Authenticated non-cacheable path (billing) forwards to origin without api_key in query string.
  const r = await worker.fetch(req("/v1/billing/me?api_key=valid-key&extra=1"), env, CTX);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.equal(calls.length, 1);
  const target = new URL(calls[0].url);
  assert.equal(target.origin, "https://origin.internal");
  assert.equal(target.searchParams.get("api_key"), null, "api_key must be stripped from forwarded URL");
  assert.equal(target.searchParams.get("extra"), "1");
  assert.equal(calls[0].init.headers.get("X-API-Key"), "valid-key");
  assert.equal(calls[0].init.headers.get("X-Origin-Secret"), "origin-secret-value");
});
