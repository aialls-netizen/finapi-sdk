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

// ---------- Atomic redeem billing tests (stateful in-memory D1 simulator) ----------

function memoryD1({ keys = [], codes = [] } = {}) {
  const initial = {
    apiKeys: new Map(keys.map((k) => [k.key_hash, { status: 1, credits_balance: 0, credits_expire_at: 0, note: "", ...k }])),
    redeemCodes: new Map(codes.map((c) => [c.code_hash, { used_by: null, used_at: null, ...c }])),
  };
  let state = structuredClone(initial);
  let lastChanges = 0;
  let queue = Promise.resolve();
  const hooks = { beforeBatch: null, beforeKeyRead: null, failWhen: null };

  function apply(st, sql, args) {
    if (sql.startsWith("SELECT * FROM redeem_codes WHERE code_hash = ?")) {
      return { rows: st.redeemCodes.has(args[0]) ? [{ ...st.redeemCodes.get(args[0]) }] : [] };
    }
    if (sql.startsWith("SELECT * FROM api_keys WHERE key_hash = ? AND status = 1")) {
      const r = st.apiKeys.get(args[0]);
      return { rows: r && r.status === 1 ? [{ ...r }] : [] };
    }
    if (sql.startsWith("UPDATE redeem_codes SET used_by = ?, used_at = ? WHERE code_hash = ? AND used_by IS NULL")) {
      const row = st.redeemCodes.get(args[2]);
      if (row && row.used_by == null) {
        row.used_by = args[0];
        row.used_at = args[1];
        lastChanges = 1;
        return { rows: [], changes: 1 };
      }
      lastChanges = 0;
      return { rows: [], changes: 0 };
    }
    if (sql.startsWith("UPDATE redeem_codes SET used_by = ? WHERE code_hash = ?")) {
      const row = st.redeemCodes.get(args[1]);
      if (row) { row.used_by = args[0]; lastChanges = 1; return { rows: [], changes: 1 }; }
      lastChanges = 0;
      return { rows: [], changes: 0 };
    }
    if (sql.startsWith("UPDATE api_keys SET credits_balance = ?, credits_expire_at = ? WHERE key_hash = ?")) {
      const row = st.apiKeys.get(args[2]);
      if (row) { row.credits_balance = args[0]; row.credits_expire_at = args[1]; lastChanges = 1; return { rows: [], changes: 1 }; }
      lastChanges = 0;
      return { rows: [], changes: 0 };
    }
    if (sql.startsWith("UPDATE api_keys SET credits_balance = credits_balance + ?")) {
      const row = st.apiKeys.get(args[3]);
      const allowed = sql.includes("changes() = 1") ? lastChanges === 1 : true;
      if (row && allowed) {
        row.credits_balance += args[0];
        row.credits_expire_at = Math.max(args[1], row.credits_expire_at) + args[2];
        lastChanges = 1;
        return { rows: [{ credits_balance: row.credits_balance, credits_expire_at: row.credits_expire_at }], changes: 1 };
      }
      lastChanges = 0;
      return { rows: [], changes: 0 };
    }
    if (sql.startsWith("INSERT INTO api_keys (key_hash, key_prefix, status, credits_balance, credits_expire_at, created_at, note)")) {
      const [keyHash, keyPrefix, credits, exp, createdAt] = args;
      if (sql.includes("WHERE changes() = 1")) {
        if (lastChanges !== 1) { lastChanges = 0; return { rows: [], changes: 0 }; }
        st.apiKeys.set(keyHash, { key_hash: keyHash, key_prefix: keyPrefix, status: 1, credits_balance: credits, credits_expire_at: exp, created_at: createdAt, note: "created by redeem code" });
        lastChanges = 1;
        return { rows: [{ credits_balance: credits, credits_expire_at: exp }], changes: 1 };
      }
      st.apiKeys.set(keyHash, { key_hash: keyHash, key_prefix: keyPrefix, status: 1, credits_balance: credits, credits_expire_at: exp, created_at: createdAt, note: args[5] || "" });
      lastChanges = 1;
      return { rows: [], changes: 1 };
    }
    throw new Error("Unhandled SQL in fake D1: " + sql);
  }

  function runOne(stmt, st) {
    if (hooks.failWhen && hooks.failWhen(stmt.sql, stmt.args)) {
      throw new Error("Injected D1 failure on: " + stmt.sql.slice(0, 60));
    }
    return apply(st, stmt.sql, stmt.args);
  }

  const db = {
    keys: () => state.apiKeys,
    codes: () => state.redeemCodes,
    hooks,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async run() { return { meta: { changes: runOne({ sql, args }, state).changes || 0 } }; },
            async first() {
              if (hooks.beforeKeyRead && sql.startsWith("SELECT * FROM api_keys")) await hooks.beforeKeyRead();
              return runOne({ sql, args }, state).rows[0] || null;
            },
            async all() { return { results: runOne({ sql, args }, state).rows }; },
          };
        },
      };
    },
    async batch(stmts) {
      // D1 serializes write batches and executes each batch atomically.
      const job = queue.then(async () => {
        if (hooks.beforeBatch) await hooks.beforeBatch();
        const draft = structuredClone(state);
        const results = [];
        for (const stmt of stmts) {
          const r = runOne(stmt, draft);
          results.push({ results: r.rows, meta: { changes: r.changes || 0 } });
        }
        state = draft;
        return results;
      });
      queue = job.then(() => undefined, () => undefined);
      return job;
    },
  };
  return db;
}

async function sha256HexTest(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function redeemCall(env, payload, apiKey) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["X-API-Key"] = apiKey;
  return worker.fetch(req("/v1/billing/redeem", { method: "POST", headers, body: JSON.stringify(payload) }), env, CTX);
}

test("redeem adds credits and days to an existing key and marks code used", async () => {
  const now = Math.floor(Date.now() / 1000);
  const codeHash = await sha256HexTest("FIN-TEST-AAAA");
  const kh1 = await sha256HexTest("fin_kh1_testkey");
  const db = memoryD1({
    keys: [{ key_hash: kh1, key_prefix: "fin_kh1", credits_balance: 100, credits_expire_at: now + 10 * 86400 }],
    codes: [{ code_hash: codeHash, code_prefix: "FIN-TES", pack: "pro_19", credits: 500, days: 30, created_at: now }],
  });
  const r = await redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "fin-test-aaaa" }, "fin_kh1_testkey");
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(b.key_created, false);
  assert.equal(b.api_key, null);
  assert.equal(b.credits_balance, 600);
  assert.ok(Math.abs(b.credits_expire_at - (now + 40 * 86400)) <= 2, `unexpected expiry ${b.credits_expire_at}`);
  assert.equal(db.keys().get(kh1).credits_balance, 600);
  assert.equal(db.codes().get(codeHash).used_by, kh1);
});

test("redeem without an API key mints a new key, returns plaintext once and binds the code to it", async () => {
  const now = Math.floor(Date.now() / 1000);
  const codeHash = await sha256HexTest("FIN-NEW-KEY");
  const db = memoryD1({
    codes: [{ code_hash: codeHash, code_prefix: "FIN-NEW", pack: "starter_9", credits: 300, days: 7, created_at: now }],
  });
  const r = await redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "FIN-NEW-KEY" });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.key_created, true);
  assert.ok(b.api_key.startsWith("fin_"));
  assert.equal(b.credits_balance, 300);
  const kh = await sha256HexTest(b.api_key);
  assert.equal(db.codes().get(codeHash).used_by, kh);
  assert.equal(db.keys().get(kh).credits_balance, 300);
});

test("redeeming two DIFFERENT codes concurrently to the same key never loses credits", async () => {
  const now = Math.floor(Date.now() / 1000);
  const hA = await sha256HexTest("FIN-CONC-A1");
  const hB = await sha256HexTest("FIN-CONC-B2");
  const khSame = await sha256HexTest("fin_same_key");
  const db = memoryD1({
    keys: [{ key_hash: khSame, key_prefix: "fin_same", credits_balance: 100, credits_expire_at: now + 5 * 86400 }],
    codes: [
      { code_hash: hA, code_prefix: "FIN-A", pack: "pro_19", credits: 1000, days: 10, created_at: now },
      { code_hash: hB, code_prefix: "FIN-B", pack: "pro_19", credits: 2000, days: 20, created_at: now },
    ],
  });
  // Hold both initial key reads until BOTH requests have read the starting balance,
  // just as a real D1 network round-trip allows them to overlap before writing back.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reads = 0;
  db.hooks.beforeKeyRead = async () => { if (++reads >= 2) release(); else await gate; };

  const [rA, rB] = await Promise.all([
    redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "FIN-CONC-A1" }, "fin_same_key"),
    redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "FIN-CONC-B2" }, "fin_same_key"),
  ]);
  assert.equal(rA.status, 200);
  assert.equal(rB.status, 200);
  assert.equal(db.keys().get(khSame).credits_balance, 3100);
  assert.equal(db.codes().get(hA).used_by, khSame);
  assert.equal(db.codes().get(hB).used_by, khSame);
});

test("redeeming the SAME code concurrently applies credits only once", async () => {
  const now = Math.floor(Date.now() / 1000);
  const h = await sha256HexTest("FIN-SAME-CODE");
  const kh1 = await sha256HexTest("fin_kh1_testkey");
  const db = memoryD1({
    keys: [{ key_hash: kh1, key_prefix: "fin_kh1", credits_balance: 50, credits_expire_at: 0 }],
    codes: [{ code_hash: h, code_prefix: "FIN-S", pack: "pro_19", credits: 700, days: 10, created_at: now }],
  });
  const [r1, r2] = await Promise.all([
    redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "FIN-SAME-CODE" }, "fin_kh1_testkey"),
    redeemCall({ DB: db, EDGE_NATIVE: "true" }, { code: "FIN-SAME-CODE" }, "fin_kh1_testkey"),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 400]);
  assert.equal(db.keys().get(kh1).credits_balance, 750);
});

test("a failure while applying credits never burns the code (atomic rollback + retry succeeds)", async () => {
  for (const withKey of [true, false]) {
    const now = Math.floor(Date.now() / 1000);
    const h = await sha256HexTest("FIN-RETRY-1");
    const kh1 = await sha256HexTest("fin_kh1_testkey");
    const db = memoryD1({
      keys: withKey ? [{ key_hash: kh1, key_prefix: "fin_kh1", credits_balance: 100, credits_expire_at: now + 86400 }] : [],
      codes: [{ code_hash: h, code_prefix: "FIN-R", pack: "pro_19", credits: 900, days: 15, created_at: now }],
    });
    const env = { DB: db, EDGE_NATIVE: "true" };
    const args = withKey ? [{ code: "FIN-RETRY-1" }, "fin_kh1_testkey"] : [{ code: "FIN-RETRY-1" }];
    db.hooks.failWhen = (sql) => (sql.startsWith("UPDATE api_keys SET credits_balance") || sql.startsWith("INSERT INTO api_keys"));
    const failed = await redeemCall(env, ...args);
    assert.equal(failed.status, 500);
    assert.equal((await failed.json()).error, "redeem_failed");
    // Code must still be unused after rollback
    assert.equal(db.codes().get(h).used_by, null, "code was burned despite failed credit update");
    assert.equal(db.keys().size, withKey ? 1 : 0);

    // User retries the same code: it now succeeds cleanly
    db.hooks.failWhen = null;
    const ok = await redeemCall(env, ...args);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.credits_balance, withKey ? 1000 : 900);
    assert.notEqual(db.codes().get(h).used_by, null);
  }
});

test("concurrently redeeming the same code without a key mints at most one key and credits once", async () => {
  const now = Math.floor(Date.now() / 1000);
  const h = await sha256HexTest("FIN-ANON-RACE");
  const db = memoryD1({
    codes: [{ code_hash: h, code_prefix: "FIN-A", pack: "pro_19", credits: 400, days: 10, created_at: now }],
  });
  const env = { DB: db, EDGE_NATIVE: "true" };
  const [r1, r2] = await Promise.all([
    redeemCall(env, { code: "FIN-ANON-RACE" }),
    redeemCall(env, { code: "FIN-ANON-RACE" }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 400]);
  assert.equal(db.keys().size, 1);
  const owner = db.codes().get(h).used_by;
  assert.ok(owner && !owner.startsWith("pending_"));
  assert.equal(db.keys().get(owner).credits_balance, 400);
});

test("redeem rejects invalid code and inactive/unknown supplied key", async () => {
  const now = Math.floor(Date.now() / 1000);
  const h = await sha256HexTest("FIN-VALID");
  const db = memoryD1({
    codes: [{ code_hash: h, code_prefix: "FIN-V", pack: "pro_19", credits: 100, days: 1, created_at: now }],
  });
  const env = { DB: db, EDGE_NATIVE: "true" };
  assert.equal((await redeemCall(env, { code: "NOPE-1234" })).status, 400);
  assert.equal((await redeemCall(env, { code: "FIN-VALID" }, "fin_missing_key")).status, 400);
  assert.equal(db.codes().get(h).used_by, null);
});
