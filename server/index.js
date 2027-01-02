// FinAPI Global Edge Gateway — Cloudflare Workers + D1 + KV
// Modes:
//  - Edge-native mode (default while ORIGIN_URL is placeholder): real market data from public feeds
//    (Coinbase/Kraken/Binance.US for crypto, Frankfurter/exchangerate-api for FX, Tencent for China A-shares)
//    + D1 SQLite billing/keys/codes + KV order-report ledger. Self-contained global service.
//  - Origin-proxy mode: set ORIGIN_URL to a non-placeholder URL and EDGE_NATIVE="false" to forward to your own FastAPI origin.
// Security:
//  - /v1/admin/* hard-blocked publicly (404). Admin operations only under /internal/* guarded by Bearer ORDER_ADMIN_TOKEN.

const MARKET_PREFIXES = ["/api/", "/fx", "/forex", "/crypto", "/stocks", "/a-share", "/market"];
const PRIVATE_PASSTHROUGH_PREFIXES = ["/v1/billing", "/api/keys", "/v1/packages"];

const FREE_DAILY_LIMIT = 500;
const FREE_RPM = 5;
const PAID_RPM = 60;

const PACK_CATALOG = {
  starter_9: { label: "Starter Pack", amount_usd: 9, credits: 60000, days: 90 },
  pro_19: { label: "Pro Pack", amount_usd: 19, credits: 200000, days: 180 },
  team_49: { label: "Team Pack", amount_usd: 49, credits: 800000, days: 180 },
};

const FIAT = new Set([
  "USD", "EUR", "GBP", "JPY", "CNY", "HKD", "SGD", "CHF", "CAD", "AUD", "NZD", "SEK", "NOK", "DKK", "KRW",
  "INR", "BRL", "ZAR", "MXN", "TRY", "PLN", "CZK", "HUF", "RON", "BGN", "HRK", "ISK", "PHP", "THB", "IDR",
  "MYR", "VND", "TWD", "ILS", "AED", "SAR", "RUB", "UAH", "PKR", "BDT", "EGP", "NGN", "KES", "CLP", "COP", "ARS", "PEN",
]);

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      ...extraHeaders,
    },
  });
}

function isPrivatePassthrough(url) {
  return PRIVATE_PASSTHROUGH_PREFIXES.some((p) => url.pathname === p || url.pathname.startsWith(p + "/"));
}

function isEdgeNative(env) {
  if (env.EDGE_NATIVE === "false") return false;
  if (!env.ORIGIN_URL || env.ORIGIN_URL.includes("example.invalid")) return true;
  return env.EDGE_NATIVE === "true";
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function generatePlainCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const chars = [];
  const rnd = new Uint8Array(12);
  crypto.getRandomValues(rnd);
  for (let i = 0; i < 12; i++) chars.push(alphabet[rnd[i] % alphabet.length]);
  return `FIN-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function checkAdminToken(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return safeEqual(token, env.ORDER_ADMIN_TOKEN || "");
}

function getApiKeyFromReq(request, url) {
  return request.headers.get("X-API-Key") || url.searchParams.get("api_key") || "";
}

function nowSec() { return Math.floor(Date.now() / 1000); }
function todayUtc() { return new Date().toISOString().slice(0, 10); }

// ---------- KV order-report ledger (payment claims by buyers) ----------

async function handleOrderSubmit(request, env) {
  if (!env.FINAPI_ORDERS) {
    return jsonResponse({ error: "orders_not_configured", message: "Order ledger unavailable; please email your PayPal transaction ID instead." }, 503);
  }
  let body;
  try { body = await request.json(); } catch { return jsonResponse({ error: "bad_json", message: "Expected JSON body." }, 400); }
  const pack = String(body.pack || "");
  if (!PACK_CATALOG[pack]) return jsonResponse({ error: "invalid_pack", message: "Pack must be one of starter_9, pro_19, team_49." }, 400);
  const txid = String(body.txid || "").trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(txid)) {
    return jsonResponse({ error: "invalid_txid", message: "Enter the PayPal Transaction ID (8-64 letters/digits, e.g. 8AB12345CD6789012)." }, 400);
  }
  const contact = String(body.contact || "").trim().slice(0, 200);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) {
    return jsonResponse({ error: "invalid_contact", message: "Enter a valid email address to receive your redemption code." }, 400);
  }
  const apiKey = String(body.api_key || "").trim().slice(0, 120);

  const dedupeKey = `tx:${txid.toUpperCase()}`;
  const existing = await env.FINAPI_ORDERS.get(dedupeKey);
  if (existing) {
    return jsonResponse({ ok: true, duplicate: true, order_ref: JSON.parse(existing).order_ref, message: "This transaction ID was already submitted. We will process it once verified." }, 200);
  }
  const orderRef = "ORD-" + txid.toUpperCase().slice(-8) + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  const now = Date.now();
  const record = {
    order_ref: orderRef, pack, pack_label: PACK_CATALOG[pack].label, expected_usd: PACK_CATALOG[pack].amount_usd,
    credits: PACK_CATALOG[pack].credits, txid, contact, api_key: apiKey || null, status: "pending_payment_check", created_at: now,
  };
  await env.FINAPI_ORDERS.put(dedupeKey, JSON.stringify(record));
  await env.FINAPI_ORDERS.put(`order:${String(now).padStart(13, "0")}:${orderRef}`, JSON.stringify(record), { expirationTtl: 180 * 24 * 3600 });
  return jsonResponse({
    ok: true, order_ref: orderRef, expected_usd: PACK_CATALOG[pack].amount_usd,
    message: "Payment report received. Once we confirm the funds in PayPal, your redemption code will be emailed to " + contact + " (within 12 hours, usually faster).",
  }, 200);
}

async function handleAdminOrders(request, env) {
  if (!checkAdminToken(request, env)) return jsonResponse({ error: "unauthorized" }, 401);
  if (!env.FINAPI_ORDERS) return jsonResponse({ error: "kv_missing" }, 503);
  if (request.method === "GET") {
    const list = await env.FINAPI_ORDERS.list({ prefix: "order:", limit: 200 });
    const orders = [];
    for (const k of list.keys) {
      const v = await env.FINAPI_ORDERS.get(k.name);
      if (v) orders.push(JSON.parse(v));
    }
    orders.reverse();
    return jsonResponse({ count: orders.length, orders }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: "bad_json" }, 400); }
    const txid = String(body.txid || "").trim().toUpperCase();
    const status = String(body.status || "").trim();
    const note = String(body.note || "").slice(0, 500);
    if (!txid || !["fulfilled", "rejected", "pending_payment_check"].includes(status)) {
      return jsonResponse({ error: "invalid_params", message: "Provide txid and status in fulfilled|rejected|pending_payment_check" }, 400);
    }
    const raw = await env.FINAPI_ORDERS.get(`tx:${txid}`);
    if (!raw) return jsonResponse({ error: "not_found" }, 404);
    const rec = JSON.parse(raw);
    rec.status = status; rec.admin_note = note; rec.updated_at = Date.now();
    await env.FINAPI_ORDERS.put(`tx:${txid}`, JSON.stringify(rec));
    await env.FINAPI_ORDERS.put(`order:${String(rec.created_at).padStart(13, "0")}:${rec.order_ref}`, JSON.stringify(rec), { expirationTtl: 180 * 24 * 3600 });
    return jsonResponse({ ok: true, order: rec }, 200);
  }
  return jsonResponse({ error: "method_not_allowed" }, 405);
}

// ---------- D1 billing (edge-native) ----------

async function insertApiKey(db, { note = "", credits = 0, days = 0 } = {}) {
  const plain = "fin_" + randomHex(24);
  const keyHash = await sha256Hex(plain);
  const now = nowSec();
  const exp = days > 0 ? now + days * 86400 : 0;
  await db.prepare("INSERT INTO api_keys (key_hash, key_prefix, status, credits_balance, credits_expire_at, created_at, note) VALUES (?, ?, 1, ?, ?, ?, ?)")
    .bind(keyHash, plain.slice(0, 11), credits, exp, now, note).run();
  return { api_key: plain, keyHash, credits_balance: credits, credits_expire_at: exp };
}

async function getFreeDailyUsed(db, keyHash) {
  const r = await db.prepare("SELECT req_count FROM daily_usage WHERE key_hash = ? AND day = ?").bind(keyHash, todayUtc()).first();
  return r ? Number(r.req_count) : 0;
}

// Atomic check-and-increment: concurrent requests cannot push req_count past limit.
async function consumeDailyQuota(db, keyHash, weight, limit) {
  const res = await db.prepare(
    "INSERT INTO daily_usage (key_hash, day, req_count) VALUES (?, ?, ?) ON CONFLICT(key_hash, day) DO UPDATE SET req_count = req_count + excluded.req_count WHERE req_count + excluded.req_count <= ?"
  ).bind(keyHash, todayUtc(), weight, limit).run();
  return (res.meta && res.meta.changes) === 1;
}

async function refundDailyQuota(db, keyHash, weight) {
  await db.prepare(
    "INSERT INTO daily_usage (key_hash, day, req_count) VALUES (?, ?, 0) ON CONFLICT(key_hash, day) DO UPDATE SET req_count = MAX(0, req_count - ?)"
  ).bind(keyHash, todayUtc(), weight).run();
}

async function handleFreeKeyIssue(request, env) {
  if (!env.DB) return jsonResponse({ error: "billing_unavailable" }, 503);
  const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const ipKey = "ipfree:" + (await sha256Hex(ip)).slice(0, 32);
  const allowed = await consumeDailyQuota(env.DB, ipKey, 1, 3);
  if (!allowed) {
    return jsonResponse({ error: "free_key_ip_limit", message: "Maximum 3 self-service free keys per IP per day. Email 16666181244@163.com for assistance." }, 429);
  }
  let k;
  try {
    k = await insertApiKey(env.DB, { note: "self-serve free key" });
  } catch (_) {
    await refundDailyQuota(env.DB, ipKey, 1).catch(() => {});
    return jsonResponse({ error: "key_issue_failed", message: "Could not create a free key right now. Please retry in a moment." }, 500);
  }
  return jsonResponse({
    api_key: k.api_key,
    tier: "free",
    free_daily_limit: FREE_DAILY_LIMIT,
    rate_limit_rpm: FREE_RPM,
    message: "Save this API key now. It is shown once. Pass it in the X-API-Key header.",
    docs_url: "https://finapi-site.pages.dev/docs",
    redeem_url: "https://finapi-site.pages.dev/redeem",
  }, 201, { "Cache-Control": "no-store" });
}

async function checkMinuteRate(db, keyHash, limitRpm) {
  const bucketKey = keyHash.slice(0, 24) + ":" + new Date().toISOString().slice(0, 16);
  const [ , sel ] = await db.batch([
    db.prepare("INSERT INTO rate_minute (bucket_key, req_count) VALUES (?, 1) ON CONFLICT(bucket_key) DO UPDATE SET req_count = req_count + 1").bind(bucketKey),
    db.prepare("SELECT req_count FROM rate_minute WHERE bucket_key = ?").bind(bucketKey),
  ]);
  const count = Number((sel.results && sel.results[0] && sel.results[0].req_count) || 0);
  return count <= limitRpm;
}

const GUEST_QUOTE_DAILY_LIMIT = 12;
const GUEST_QUOTE_RPM = 3;

async function checkGuestDailyQuota(db, guestHash, limit) {
  return consumeDailyQuota(db, guestHash, 1, limit);
}

async function handleGuestMcpCall(request, rpc, env) {
  const id = rpc && rpc.id !== undefined ? rpc.id : null;
  const name = rpc && rpc.params && rpc.params.name;
  const args = (rpc && rpc.params && rpc.params.arguments) || {};
  const upgradeText = "Get a free API key (500 req/day, includes get_history and 5 req/min) by running: curl -X POST https://finapi-site.pages.dev/v1/keys/free — then pass header X-API-Key. Optional one-time credit packs: https://finapi-site.pages.dev/#pricing";

  const isErrResult = (text) => jsonResponse({
    jsonrpc: "2.0", id,
    result: { content: [{ type: "text", text }], isError: true },
  }, 200, { "Cache-Control": "no-store" });

  if (rpc.method !== "tools/call") {
    return jsonResponse({ jsonrpc: "2.0", error: { code: -32001, message: "Provide X-API-Key header for this method. " + upgradeText }, id }, 401);
  }
  if (name !== "get_quote") {
    return isErrResult("Guest trial covers single-symbol spot quotes (get_quote) only. To use get_history or higher volume, " + upgradeText);
  }
  const symbol = typeof args.symbol === "string" ? args.symbol.trim().slice(0, 20) : "";
  if (!symbol) return isErrResult("Missing symbol string (examples: EURUSD, BTCUSDT, ETHUSDT, 600519.SH, 000001.SZ).");

  const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const guestHash = "guest:" + (await sha256Hex(ip)).slice(0, 32);
  const withinMin = await checkMinuteRate(env.DB, guestHash, GUEST_QUOTE_RPM);
  if (!withinMin) {
    return isErrResult("Guest trial rate limit (" + GUEST_QUOTE_RPM + " req/min per IP) reached. For immediate uninterrupted use, " + upgradeText);
  }
  const allowedDay = await checkGuestDailyQuota(env.DB, guestHash, GUEST_QUOTE_DAILY_LIMIT);
  if (!allowedDay) {
    return isErrResult("Daily guest trial quota (" + GUEST_QUOTE_DAILY_LIMIT + " free spot quotes/day per IP) exhausted. To keep going right now, " + upgradeText);
  }
  try {
    const data = await fetchQuote(symbol);
    data._guest_trial = { daily_limit_per_ip: GUEST_QUOTE_DAILY_LIMIT, note: "Unauthenticated trial. For 500 req/day and get_history, get a free API key.", key_url: "https://finapi-site.pages.dev/v1/keys/free" };
    return jsonResponse({
      jsonrpc: "2.0", id,
      result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false },
    }, 200, { "Cache-Control": "no-store" });
  } catch (e) {
    return isErrResult("Data fetch error for symbol '" + symbol + "': " + String(e && e.message || e));
  }
}

async function authorizeAndBill(env, request, url, weight = 1) {
  const apiKey = getApiKeyFromReq(request, url);
  if (!apiKey) return { errorResponse: jsonResponse({ error: "invalid_api_key", message: "Provide a valid X-API-Key header. Get an instant free key at https://finapi-site.pages.dev" }, 401) };
  const keyHash = await sha256Hex(apiKey);
  const row = await env.DB.prepare("SELECT * FROM api_keys WHERE key_hash = ? AND status = 1").bind(keyHash).first();
  if (!row) return { errorResponse: jsonResponse({ error: "invalid_api_key", message: "Invalid or revoked API key." }, 401) };

  const now = nowSec();
  const isPaidActive = Number(row.credits_expire_at) > now && Number(row.credits_balance) >= weight;
  const rpm = isPaidActive ? PAID_RPM : FREE_RPM;
  const withinRate = await checkMinuteRate(env.DB, keyHash, rpm);
  if (!withinRate) {
    return { errorResponse: jsonResponse({ error: "rate_limit_exceeded", message: `Rate limit ${rpm} req/min exceeded.`, retry_after: 20 }, 429, { "Retry-After": "20" }) };
  }

  let tier = isPaidActive ? "paid" : "free";
  let billedFrom = null;
  if (weight > 0) {
    if (isPaidActive) {
      const res = await env.DB.prepare("UPDATE api_keys SET credits_balance = credits_balance - ? WHERE key_hash = ? AND credits_balance >= ? AND credits_expire_at > ?")
        .bind(weight, keyHash, weight, now).run();
      if ((res.meta && res.meta.changes) === 1) { billedFrom = "paid"; tier = "paid"; }
    }
    if (!billedFrom) {
      const ok = await consumeDailyQuota(env.DB, keyHash, weight, FREE_DAILY_LIMIT);
      if (ok) {
        billedFrom = "free";
        tier = "free";
      } else {
        return { errorResponse: jsonResponse({ error: "insufficient_credits", message: "Daily free quota (500) or credits balance exhausted. Redeem a credits pack at https://finapi-site.pages.dev/redeem" }, 402) };
      }
    }
  }
  return { ok: true, keyHash, row, tier, billedWeight: weight, billedFrom };
}

// Compensate a charge when no market data could be delivered to the caller.
async function refundBilling(env, auth) {
  if (!auth || !auth.billedWeight || !auth.billedFrom) return;
  try {
    if (auth.billedFrom === "paid") {
      await env.DB.prepare("UPDATE api_keys SET credits_balance = credits_balance + ? WHERE key_hash = ?")
        .bind(auth.billedWeight, auth.keyHash).run();
    } else {
      await refundDailyQuota(env.DB, auth.keyHash, auth.billedWeight);
    }
  } catch (_) { /* never mask the original upstream error if the compensating write fails */ }
}

async function handleEdgeBillingMe(request, url, env) {
  const auth = await authorizeAndBill(env, request, url, 0);
  if (auth.errorResponse) return auth.errorResponse;
  const fresh = await env.DB.prepare("SELECT * FROM api_keys WHERE key_hash = ?").bind(auth.keyHash).first();
  const isPaid = Number(fresh.credits_expire_at) > nowSec() && Number(fresh.credits_balance) > 0;
  const freeUsed = await getFreeDailyUsed(env.DB, auth.keyHash);
  return jsonResponse({
    key_prefix: fresh.key_prefix,
    tier: isPaid ? "paid" : "free",
    credits_balance: Number(fresh.credits_balance),
    credits_expire_at: Number(fresh.credits_expire_at),
    rate_limit_rpm: isPaid ? PAID_RPM : FREE_RPM,
    free_daily_used: freeUsed,
    free_daily_remaining: Math.max(0, FREE_DAILY_LIMIT - freeUsed),
    free_daily_limit: FREE_DAILY_LIMIT,
    paid_credits_active: isPaid,
  }, 200, { "Cache-Control": "no-store" });
}

async function handleEdgeRedeem(request, env) {
  let body;
  try { body = await request.json(); } catch { return jsonResponse({ error: "bad_json", message: "Expected JSON body." }, 400); }
  const codeStr = String(body.code || "").trim().toUpperCase();
  if (codeStr.length < 8) return jsonResponse({ error: "invalid_code", message: "Enter a valid redemption code." }, 400);
  const codeHash = await sha256Hex(codeStr);
  const codeRow = await env.DB.prepare("SELECT * FROM redeem_codes WHERE code_hash = ?").bind(codeHash).first();
  if (!codeRow) return jsonResponse({ error: "invalid_code", message: "Redemption code not found or invalid." }, 400);
  if (codeRow.used_by) return jsonResponse({ error: "code_already_redeemed", message: "This redemption code has already been used." }, 400);

  const db = env.DB;
  const now = nowSec();
  const suppliedKey = request.headers.get("X-API-Key") || body.api_key || "";
  let keyHash, plainKeyToReturn = null, keyCreated = false;

  if (suppliedKey) {
    keyHash = await sha256Hex(String(suppliedKey).trim());
    const currentRow = await db.prepare("SELECT * FROM api_keys WHERE key_hash = ? AND status = 1").bind(keyHash).first();
    if (!currentRow) return jsonResponse({ error: "invalid_api_key", message: "The supplied API key does not exist or is inactive. Leave API key blank to generate a new one." }, 400);
  } else {
    plainKeyToReturn = "fin_" + randomHex(24);
    keyHash = await sha256Hex(plainKeyToReturn);
    keyCreated = true;
  }

  const credits = Number(codeRow.credits);
  const days = Number(codeRow.days);
  // Claim and credit in a single D1 batch so a failed write never burns the code.
  // changes() ties the credit write to this claim, and SQL increments avoid lost updates.
  const creditStmt = suppliedKey
    ? db.prepare("UPDATE api_keys SET credits_balance = credits_balance + ?, credits_expire_at = MAX(?, credits_expire_at) + ? WHERE key_hash = ? AND changes() = 1 RETURNING credits_balance, credits_expire_at")
      .bind(credits, now, days * 86400, keyHash)
    : db.prepare("INSERT INTO api_keys (key_hash, key_prefix, status, credits_balance, credits_expire_at, created_at, note) SELECT ?, ?, 1, ?, ?, ?, 'created by redeem code' WHERE changes() = 1 RETURNING credits_balance, credits_expire_at")
      .bind(keyHash, plainKeyToReturn.slice(0, 11), credits, now + days * 86400, now);

  let claimRes, creditRes;
  try {
    [claimRes, creditRes] = await db.batch([
      db.prepare("UPDATE redeem_codes SET used_by = ?, used_at = ? WHERE code_hash = ? AND used_by IS NULL")
        .bind(keyHash, now, codeHash),
      creditStmt,
    ]);
  } catch {
    return jsonResponse({ error: "redeem_failed", message: "Redemption could not be completed and your code was not used. Please try again." }, 500, { "Cache-Control": "no-store" });
  }

  const applied = creditRes && creditRes.results && creditRes.results[0];
  if (!claimRes?.meta || claimRes.meta.changes !== 1 || !applied) {
    return jsonResponse({ error: "code_already_redeemed", message: "This code was just redeemed." }, 400);
  }
  const newBalance = Number(applied.credits_balance);
  const newExp = Number(applied.credits_expire_at);

  return jsonResponse({
    ok: true,
    added_credits: credits,
    added_days: days,
    credits_balance: newBalance,
    credits_expire_at: newExp,
    key_created: keyCreated,
    api_key: plainKeyToReturn, // plaintext returned ONLY when a brand-new key is minted
    message: keyCreated ? "Credits applied and a new API key was generated. Copy and save your API key now — it will not be shown again." : "Credits applied to your API key.",
  }, 200, { "Cache-Control": "no-store" });
}

async function handleInternalCodes(request, url, env) {
  if (!checkAdminToken(request, env)) return jsonResponse({ error: "unauthorized" }, 401);
  if (!env.DB) return jsonResponse({ error: "db_missing" }, 503);
  if (request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: "bad_json" }, 400); }
    const pack = String(body.pack || "");
    const spec = PACK_CATALOG[pack];
    if (!spec) return jsonResponse({ error: "invalid_pack", message: "pack must be starter_9 | pro_19 | team_49" }, 400);
    const count = Math.min(50, Math.max(1, Number(body.count || 1)));
    const orderRef = body.order_ref ? String(body.order_ref).slice(0, 80) : null;
    const out = [];
    for (let i = 0; i < count; i++) {
      const code = generatePlainCode();
      const ch = await sha256Hex(code);
      await env.DB.prepare("INSERT INTO redeem_codes (code_hash, code_prefix, pack, credits, days, order_ref, created_at, code_plain) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(ch, code.slice(0, 7), pack, spec.credits, spec.days, orderRef, nowSec(), code).run();
      out.push({ code, pack, credits: spec.credits, days: spec.days });
    }
    return jsonResponse({ count: out.length, codes: out }, 201);
  }
  if (request.method === "GET") {
    const status = url.searchParams.get("status") || "all";
    const limit = Math.min(200, Number(url.searchParams.get("limit") || 50));
    const where = status === "unused" ? "WHERE used_by IS NULL" : status === "used" ? "WHERE used_by IS NOT NULL" : "";
    const rows = await env.DB.prepare(`SELECT code_plain, pack, credits, days, used_by, used_at, order_ref, created_at FROM redeem_codes ${where} ORDER BY created_at DESC LIMIT ?`).bind(limit).all();
    return jsonResponse({ codes: rows.results || [] }, 200);
  }
  return jsonResponse({ error: "method_not_allowed" }, 405);
}

async function handleInternalStats(request, env) {
  if (!checkAdminToken(request, env)) return jsonResponse({ error: "unauthorized" }, 401);
  const db = env.DB;
  const keys = await db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN credits_balance > 0 AND credits_expire_at > ? THEN 1 ELSE 0 END) AS paid_keys FROM api_keys WHERE status = 1").bind(nowSec()).first();
  const codes = await db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN used_by IS NOT NULL THEN 1 ELSE 0 END) AS used FROM redeem_codes").first();
  return jsonResponse({
    active_keys: Number(keys?.n || 0), keys_with_credits: Number(keys?.paid_keys || 0),
    total_codes: Number(codes?.total || 0), redeemed_codes: Number(codes?.used || 0),
  }, 200);
}

// ---------- Self-serve BTC checkout (on-chain verification via public Esplora APIs, D1 auto-delivery) ----------

const DEFAULT_BTC_ADDRESS = "1MLcB51Zya52oV445GZGMn1qqeYEAJ67Ds";
const BTC_ORDER_WINDOW_SEC = 24 * 3600; // orders remain payable for 24h (advisory quote lock 30 min)

function btcReceivingAddress(env) {
  return String(env.BTC_RECEIVING_ADDRESS || DEFAULT_BTC_ADDRESS).trim();
}

async function ensureBtcTable(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS btc_orders (
      order_id TEXT PRIMARY KEY,
      pack TEXT NOT NULL,
      expected_sats INTEGER NOT NULL,
      btc_usd_rate REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      txid TEXT,
      paid_sats INTEGER DEFAULT 0,
      code_plain TEXT,
      ip_hash TEXT,
      created_at INTEGER NOT NULL,
      paid_at INTEGER
    )`
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_btc_orders_created ON btc_orders(created_at)").run();
  // Primary key on txid guarantees a Bitcoin transaction can only ever fulfill one order.
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS btc_tx_claims (txid TEXT PRIMARY KEY, order_id TEXT NOT NULL, created_at INTEGER NOT NULL)"
  ).run();
}

function randomIntRange(min, maxInclusive) {
  const span = maxInclusive - min + 1;
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return min + (arr[0] % span);
}

async function handleBtcCreateOrder(request, env) {
  if (!env.DB) return jsonResponse({ error: "billing_unavailable" }, 503);
  let body = {};
  try { body = await request.json(); } catch (_) { /* empty body allowed with default pack */ }
  const pack = String(body.pack || "pro_19");
  const spec = PACK_CATALOG[pack];
  if (!spec) return jsonResponse({ error: "invalid_pack", message: "pack must be starter_9 | pro_19 | team_49" }, 400);

  await ensureBtcTable(env);
  const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const ipHash = await sha256Hex("btcip:" + ip);
  const now = nowSec();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM btc_orders WHERE ip_hash = ? AND created_at > ?")
    .bind(ipHash, now - 3600).first();
  if (Number(recent?.n || 0) >= 10) {
    return jsonResponse({ error: "btc_order_rate_limit", message: "Too many BTC orders from this network in the last hour. Please retry later or use an existing order link." }, 429);
  }

  const spot = await fetchCryptoSpot("BTCUSDT");
  const rate = Number(spot.price);
  if (!(rate > 1000)) return jsonResponse({ error: "btc_price_unavailable", message: "Could not fetch BTC/USD reference rate. Please retry in a moment." }, 503);

  // Lock in sats: 1.5% volatility buffer, rounded down to 10 sats, plus a unique 11..109 satoshi fingerprint
  // so concurrent orders for the same pack never collide on-chain.
  const baseSats = Math.floor((spec.amount_usd * 1.015) / rate * 1e8 / 10) * 10;
  let expectedSats = baseSats + randomIntRange(11, 109);
  for (let i = 0; i < 8; i++) {
    const clash = await env.DB.prepare("SELECT order_id FROM btc_orders WHERE expected_sats = ? AND status != 'expired' AND created_at > ? LIMIT 1")
      .bind(expectedSats, now - BTC_ORDER_WINDOW_SEC).first();
    if (!clash) break;
    expectedSats = baseSats + randomIntRange(11, 109);
  }

  const orderId = "btc_" + randomHex(12);
  await env.DB.prepare("INSERT INTO btc_orders (order_id, pack, expected_sats, btc_usd_rate, status, ip_hash, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
    .bind(orderId, pack, expectedSats, rate, ipHash, now).run();

  if (randomIntRange(1, 10) === 1) {
    await env.DB.prepare("DELETE FROM btc_orders WHERE status != 'paid' AND created_at < ?").bind(now - 3 * 86400).run().catch(() => {});
  }

  const addr = btcReceivingAddress(env);
  const btcStr = (expectedSats / 1e8).toFixed(8);
  return jsonResponse({
    order_id: orderId,
    pack,
    pack_label: spec.label,
    credits: spec.credits,
    days: spec.days,
    usd: spec.amount_usd,
    btc_usd_rate: rate,
    address: addr,
    sats: expectedSats,
    btc_amount: btcStr,
    btc_uri: `bitcoin:${addr}?amount=${btcStr}`,
    status: "pending",
    confirmations_required: 1,
    price_lock_note: "Quote reference locked at creation; orders remain valid for 24 hours.",
    created_at: now,
    expires_at: now + BTC_ORDER_WINDOW_SEC,
    poll_url: `/v1/btc/orders/${orderId}`,
  }, 201, { "Cache-Control": "no-store" });
}

async function fetchBtcAddressActivity(addr) {
  const bases = ["https://mempool.space/api", "https://blockstream.info/api"];
  for (const base of bases) {
    try {
      const [confR, memR, tipR] = await Promise.allSettled([
        fetchJsonWithTimeout(`${base}/address/${addr}/txs`, 5500),
        fetchJsonWithTimeout(`${base}/address/${addr}/txs/mempool`, 5000),
        fetchJsonWithTimeout(`${base}/blocks/tip/height`, 4500),
      ]);
      const confirmedTxs = confR.status === "fulfilled" && Array.isArray(confR.value) ? confR.value : null;
      if (!confirmedTxs) throw new Error("confirmed tx list unavailable");
      const mempoolTxs = memR.status === "fulfilled" && Array.isArray(memR.value) ? memR.value : [];
      const tipHeight = tipR.status === "fulfilled" && Number(tipR.value) > 0 ? Number(tipR.value) : null;
      return { confirmedTxs, mempoolTxs, tipHeight };
    } catch (_) { /* try next esplora mirror */ }
  }
  throw new Error("all esplora mirrors unreachable");
}

function satsToAddr(tx, addr) {
  let s = 0;
  for (const o of tx.vout || []) {
    if (o && o.scriptpubkey_address === addr) s += Number(o.value || 0);
  }
  return s;
}

async function fulfillBtcOrder(env, row, paidSats, txids) {
  const spec = PACK_CATALOG[row.pack];
  if (!spec) throw new Error("unknown pack on order");
  const code = generatePlainCode();
  const ch = await sha256Hex(code);
  const now = nowSec();
  const txList = [...new Set(txids)];

  // One atomic D1 batch: claim order -> claim each txid (PK) -> mint code.
  // changes() chains the guard, and a PK conflict on btc_tx_claims rolls back the whole batch.
  const stmts = [
    env.DB.prepare("UPDATE btc_orders SET status = 'paid', txid = ?, paid_sats = ?, code_plain = ?, paid_at = ? WHERE order_id = ? AND status != 'paid'")
      .bind(txList.join(","), paidSats, code, now, row.order_id),
  ];
  for (const t of txList) {
    stmts.push(env.DB.prepare("INSERT INTO btc_tx_claims (txid, order_id, created_at) SELECT ?, ?, ? WHERE changes() = 1")
      .bind(t, row.order_id, now));
  }
  stmts.push(env.DB.prepare("INSERT INTO redeem_codes (code_hash, code_prefix, pack, credits, days, order_ref, created_at, code_plain) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1")
    .bind(ch, code.slice(0, 7), row.pack, spec.credits, spec.days, "BTC-" + row.order_id, now, code));

  try {
    const results = await env.DB.batch(stmts);
    if (results[0]?.meta?.changes === 1) {
      return { ok: true, code, txid: txList.join(","), paidSats };
    }
    // Another concurrent poll already fulfilled this same order — return its code.
    const cur = await env.DB.prepare("SELECT * FROM btc_orders WHERE order_id = ?").bind(row.order_id).first();
    if (cur && cur.status === "paid" && cur.code_plain) {
      return { ok: true, code: cur.code_plain, txid: cur.txid, paidSats: Number(cur.paid_sats || paidSats) };
    }
    return { ok: false, reason: "not_completed" };
  } catch (_) {
    // Either a transient D1 error (whole batch rolled back, code not orphaned) or a txid already
    // claimed by a different order. Check whether this order still completed.
    const cur = await env.DB.prepare("SELECT * FROM btc_orders WHERE order_id = ?").bind(row.order_id).first().catch(() => null);
    if (cur && cur.status === "paid" && cur.code_plain) {
      return { ok: true, code: cur.code_plain, txid: cur.txid, paidSats: Number(cur.paid_sats || paidSats) };
    }
    return { ok: false, reason: "claim_conflict" };
  }
}

async function handleBtcOrderStatus(env, orderId) {
  if (!env.DB) return jsonResponse({ error: "billing_unavailable" }, 503);
  await ensureBtcTable(env);
  const row = await env.DB.prepare("SELECT * FROM btc_orders WHERE order_id = ?").bind(orderId).first();
  if (!row) return jsonResponse({ error: "not_found", message: "Order not found." }, 404);

  const spec = PACK_CATALOG[row.pack] || {};
  const base = {
    order_id: row.order_id,
    pack: row.pack,
    pack_label: spec.label || row.pack,
    credits: spec.credits,
    days: spec.days,
    expected_sats: Number(row.expected_sats),
    sats: Number(row.expected_sats),
    address: btcReceivingAddress(env),
    btc_amount: (Number(row.expected_sats) / 1e8).toFixed(8),
    created_at: Number(row.created_at),
    expires_at: Number(row.created_at) + BTC_ORDER_WINDOW_SEC,
  };
  const paidPayload = (code, txid, paidSats) => ({
    ...base, status: "paid", code, txid, paid_sats: paidSats,
    confirmations: 1,
    message: "Payment confirmed. Your redemption code is ready below — redeem it on any API key (or leave API key blank to mint a fresh one).",
  });

  if (row.status === "paid" && row.code_plain) {
    return jsonResponse(paidPayload(row.code_plain, row.txid, Number(row.paid_sats || row.expected_sats)), 200, { "Cache-Control": "no-store" });
  }

  const now = nowSec();
  if (now > Number(row.created_at) + BTC_ORDER_WINDOW_SEC) {
    return jsonResponse({ ...base, status: "expired", paid_sats: 0, message: "This order expired after 24 hours without confirmed payment. Please create a fresh order." }, 200, { "Cache-Control": "no-store" });
  }

  let activity;
  try {
    activity = await fetchBtcAddressActivity(base.address);
  } catch (e) {
    return jsonResponse({ ...base, status: row.status === "seen" ? "confirming" : "pending", paid_sats: Number(row.paid_sats || 0), chain_check_deferred: true, message: "Chain scan briefly unavailable; retrying automatically..." }, 200, { "Cache-Control": "no-store" });
  }

  // Exclude txids already credited to other orders so one payment can never buy two packs.
  const usedRows = (await env.DB.prepare("SELECT order_id, txid FROM btc_orders WHERE txid IS NOT NULL AND order_id != ?").bind(orderId).all()).results || [];
  const usedTx = new Set();
  for (const r of usedRows) for (const t of String(r.txid || "").split(",")) if (t) usedTx.add(t);
  for (const c of (await env.DB.prepare("SELECT txid FROM btc_tx_claims WHERE order_id != ?").bind(orderId).all()).results || []) {
    if (c.txid) usedTx.add(c.txid);
  }

  // Fingerprints of other still-open orders so their exact payments are never absorbed as our partial top-up.
  const openOrders = (await env.DB.prepare("SELECT order_id, expected_sats FROM btc_orders WHERE status != 'paid' AND created_at > ?")
    .bind(now - BTC_ORDER_WINDOW_SEC).all()).results || [];
  const otherFingerprints = new Set();
  for (const o of openOrders) if (o.order_id !== orderId) otherFingerprints.add(Number(o.expected_sats));

  const expectedSats = Number(row.expected_sats);
  let confirmedSats = 0, mempoolSats = 0;
  const matchedTxids = [];
  const allTxs = [
    ...activity.confirmedTxs.map((t) => ({ t, confirmed: true })),
    ...activity.mempoolTxs.map((t) => ({ t, confirmed: false })),
  ];
  for (const { t, confirmed } of allTxs) {
    if (!t || !t.txid || usedTx.has(t.txid)) continue;
    const outSats = satsToAddr(t, base.address);
    if (outSats <= 0) continue;
    const bTime = Number(t.status?.block_time || 0);
    if (confirmed && bTime && bTime < Number(row.created_at) - 180) continue;

    // Exact satoshi fingerprint only (a fixed +100,000 sats tolerance dwarfs small packs and
    // lets a larger pack's payment hijack a smaller order). Partial top-ups must be strictly
    // smaller than expected and must not collide with another open order's exact fingerprint.
    const outsToAddr = (t.vout || []).filter((o) => o && o.scriptpubkey_address === base.address).map((o) => Number(o.value));
    const hasExactOut = outsToAddr.includes(expectedSats) || outSats === expectedSats;
    const isPostOrderTopUp = confirmed && bTime >= Number(row.created_at) && outSats < expectedSats
      && !otherFingerprints.has(outSats) && !outsToAddr.some((v) => otherFingerprints.has(v));
    if (!hasExactOut && !isPostOrderTopUp) continue;

    if (confirmed) {
      confirmedSats += outSats;
    } else {
      mempoolSats += outSats;
    }
    matchedTxids.push(t.txid);
  }

  const totalSats = confirmedSats + mempoolSats;
  if (confirmedSats >= expectedSats) {
    const res = await fulfillBtcOrder(env, row, confirmedSats, matchedTxids);
    if (res.ok) return jsonResponse(paidPayload(res.code, res.txid, res.paidSats), 200, { "Cache-Control": "no-store" });
    return jsonResponse({
      ...base, status: "pending", paid_sats: 0,
      message: "Matching transaction is already linked to another order or temporarily locked. If you sent this payment, please contact support with your txid.",
    }, 200, { "Cache-Control": "no-store" });
  }

  if (totalSats >= Number(row.expected_sats)) {
    if (row.status !== "seen") {
      await env.DB.prepare("UPDATE btc_orders SET status = 'seen', paid_sats = ? WHERE order_id = ? AND status = 'pending'").bind(totalSats, orderId).run();
    }
    return jsonResponse({
      ...base, status: "confirming", paid_sats: totalSats, confirmed_sats: confirmedSats,
      txids: matchedTxids,
      message: "Payment detected in mempool! Your code unlocks automatically after 1 network confirmation (typically ~10 minutes). You can leave this page open.",
    }, 200, { "Cache-Control": "no-store" });
  }

  if (totalSats > 0) {
    return jsonResponse({
      ...base, status: "partial", paid_sats: totalSats,
      remaining_sats: Number(row.expected_sats) - totalSats,
      remaining_btc: ((Number(row.expected_sats) - totalSats) / 1e8).toFixed(8),
      message: "Partial payment received. Send the remaining sats to the same address to unlock your code automatically.",
    }, 200, { "Cache-Control": "no-store" });
  }

  return jsonResponse({ ...base, status: "pending", paid_sats: 0, message: "Waiting for your BTC transaction..." }, 200, { "Cache-Control": "no-store" });
}

// ---------- Real market data fetchers (Cloudflare edge egress tested 2026-12-24) ----------

function normalizeSymbol(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[\s_]/g, "");
}

function assetClassOf(symbol) {
  const s = normalizeSymbol(symbol);
  if (/^(SH|SZ)\d{6}$/.test(s) || /^\d{6}\.(SH|SZ)$/.test(s) || (/^\d{6}$/.test(s) && /^[036]/.test(s))) return "ashare";
  const clean = s.replace(/[^A-Z]/g, "");
  if (clean.length === 6 && FIAT.has(clean.slice(0, 3)) && FIAT.has(clean.slice(3, 6))) return "fx";
  return "crypto";
}

function toTencentCode(symbol) {
  const s = symbol.toLowerCase();
  if (/^(sh|sz)\d{6}$/.test(s)) return s;
  const digits = s.replace(/\D/g, "");
  if (s.endsWith(".sh")) return "sh" + digits;
  if (s.endsWith(".sz")) return "sz" + digits;
  return (digits.startsWith("6") ? "sh" : "sz") + digits;
}

async function fetchJsonWithTimeout(u, timeoutMs = 7000, headers = {}) {
  const r = await fetch(u, { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0 (compatible; FinAPI/1.0)", Accept: "application/json", ...headers } });
  if (!r.ok) throw new Error("upstream HTTP " + r.status);
  return r.json();
}

async function fetchFxSpot(base, quote) {
  try {
    const d = await fetchJsonWithTimeout(`https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`, 5000);
    const price = d && d.rates && Number(d.rates[quote]);
    if (price > 0) {
      const ts = d.date ? Math.floor(new Date(d.date + "T00:00:00Z").getTime() / 1000) : nowSec();
      return { price, currency: quote, timestamp: ts, source: "ecb_frankfurter", note: "ECB daily reference rate (not intraday tick)" };
    }
  } catch (_) { /* fallback below */ }
  const d2 = await fetchJsonWithTimeout(`https://open.er-api.com/v6/latest/${base}`, 6000);
  const price2 = d2 && d2.rates && Number(d2.rates[quote]);
  if (price2 > 0) {
    return { price: price2, currency: quote, timestamp: Number(d2.time_last_update_unix || nowSec()), source: "exchangerate_api" };
  }
  throw new Error("FX rate unavailable for " + base + "/" + quote);
}

function cryptoBase(symbol) {
  const s = symbol.replace("/", "").replace("-", "").toUpperCase();
  for (const suf of ["USDT", "USDC", "USD"]) {
    if (s.endsWith(suf) && s.length > suf.length) return s.slice(0, -suf.length);
  }
  return s;
}

async function fetchCryptoSpot(symbol) {
  const base = cryptoBase(symbol);
  try {
    const d = await fetchJsonWithTimeout(`https://api.coinbase.com/v2/prices/${base}-USD/spot`, 5000);
    const price = Number(d?.data?.amount);
    if (price > 0) return { price, currency: "USD", timestamp: nowSec(), source: "coinbase" };
  } catch (_) { /* fallback */ }
  try {
    const kp = base === "BTC" ? "XBTUSD" : base + "USD";
    const d = await fetchJsonWithTimeout(`https://api.kraken.com/0/public/Ticker?pair=${kp}`, 6000);
    const first = Object.values(d.result || {})[0];
    const price = first ? Number(first.c[0]) : 0;
    if (price > 0) return { price, currency: "USD", timestamp: nowSec(), source: "kraken" };
  } catch (_) { /* fallback */ }
  const d3 = await fetchJsonWithTimeout(`https://api.binance.us/api/v3/ticker/price?symbol=${base}USDT`, 6000);
  const p3 = Number(d3.price);
  if (p3 > 0) return { price: p3, currency: "USD", timestamp: nowSec(), source: "binance_us" };
  throw new Error("Crypto quote unavailable for " + base);
}

async function fetchAshareSpot(symbol) {
  const code = toTencentCode(symbol);
  const r = await fetch(`https://qt.gtimg.cn/q=${code}`, { signal: AbortSignal.timeout(7000), headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error("Tencent HTTP " + r.status);
  const buf = await r.arrayBuffer();
  const text = new TextDecoder("gbk").decode(buf);
  const m = text.match(/="([^"]*)"/);
  if (!m || !m[1]) throw new Error("Symbol not found on Tencent feed: " + symbol);
  const f = m[1].split("~");
  const price = parseFloat(f[3]);
  if (!(price > 0)) throw new Error("Invalid price in Tencent quote for " + symbol);
  let ts = nowSec();
  const tsField = f.find((x) => /^\d{14}$/.test(x));
  if (tsField) {
    const y = Number(tsField.slice(0, 4)), mo = Number(tsField.slice(4, 6)) - 1, day = Number(tsField.slice(6, 8));
    const hh = Number(tsField.slice(8, 10)) - 8, mi = Number(tsField.slice(10, 12)), ss = Number(tsField.slice(12, 14)); // CST (UTC+8) -> UTC
    ts = Math.floor(Date.UTC(y, mo, day, hh, mi, ss) / 1000);
  }
  return {
    price, currency: "CNY", timestamp: ts, source: "tencent",
    name: f[1], open: parseFloat(f[5]) || undefined, prev_close: parseFloat(f[4]) || undefined,
    market_session_note: "China A-share market hours 09:30-11:30 & 13:00-15:00 CST (last close if outside hours)",
  };
}

async function fetchQuote(symbol) {
  const s = normalizeSymbol(symbol);
  if (!s) throw new Error("Missing symbol");
  const cls = assetClassOf(s);
  let q;
  if (cls === "ashare") q = await fetchAshareSpot(s);
  else if (cls === "fx") q = await fetchFxSpot(s.slice(0, 3), s.slice(3, 6));
  else q = await fetchCryptoSpot(s);
  return { symbol: s, asset_class: cls, ...q };
}

async function fetchHistory(symbol, interval = "1d", limit = 100) {
  const s = normalizeSymbol(symbol);
  const n = Math.min(500, Math.max(1, Number(limit) || 100));
  const cls = assetClassOf(s);
  if (cls === "crypto") {
    const base = cryptoBase(s);
    const granMap = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "6h": 21600, "1d": 86400 };
    const gran = granMap[interval] || 86400;
    const rows = await fetchJsonWithTimeout(`https://api.exchange.coinbase.com/products/${base}-USD/candles?granularity=${gran}`, 8000);
    const arr = Array.isArray(rows) ? rows : [];
    const bars = arr.map((r) => ({ timestamp: Number(r[0]), open: Number(r[3]), high: Number(r[2]), low: Number(r[1]), close: Number(r[4]), volume: Number(r[5]) }))
      .sort((a, b) => a.timestamp - b.timestamp).slice(-n);
    return { symbol: s, interval: gran === 86400 ? "1d" : interval, source: "coinbase", bars };
  }
  if (cls === "ashare") {
    const code = toTencentCode(s);
    const d = await fetchJsonWithTimeout(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${code},day,,,${Math.min(n, 320)},qfq`, 9000);
    const node = (d.data && d.data[code]) || {};
    const rows = node.qfqday || node.day || [];
    const bars = rows.slice(-n).map((r) => ({ date: r[0], open: Number(r[1]), close: Number(r[2]), high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]) }));
    return { symbol: s, interval: "1d", source: "tencent_qfq", bars };
  }
  const base = s.slice(0, 3), quote = s.slice(3, 6);
  const end = new Date();
  const start = new Date(end.getTime() - Math.min(n * 2 + 10, 400) * 86400 * 1000);
  const ds = (dt) => dt.toISOString().slice(0, 10);
  const d = await fetchJsonWithTimeout(`https://api.frankfurter.dev/v1/${ds(start)}..${ds(end)}?base=${base}&symbols=${quote}`, 8000);
  const rates = d.rates || {};
  const bars = Object.keys(rates).sort().slice(-n).map((day) => {
    const v = Number(rates[day][quote]);
    return { date: day, open: v, high: v, low: v, close: v };
  });
  return { symbol: s, interval: "1d", source: "ecb_frankfurter_daily", bars };
}

function marketParamsFromUrl(url) {
  return {
    symbol: normalizeSymbol(url.searchParams.get("symbol") || url.searchParams.get("symbols") || ""),
    interval: url.searchParams.get("interval") || "1d",
    limit: Number(url.searchParams.get("limit") || 100),
  };
}

async function handleEdgeMarketGet(request, url, env, ctx) {
  const isHistory = url.pathname.includes("history") || url.pathname.includes("kline") || url.pathname.includes("ohlcv");
  const isQuote = url.pathname.includes("quote") || url.pathname.includes("price") || url.pathname === "/fx" || url.pathname === "/crypto";
  if (!isHistory && !isQuote) {
    return jsonResponse({ error: "endpoint_not_found", message: "Use GET /api/quote?symbol=EURUSD|BTCUSDT|600519.SH or GET /api/history?symbol=BTCUSDT&interval=1d&limit=100" }, 404);
  }
  const params = marketParamsFromUrl(url);
  if (!params.symbol) return jsonResponse({ error: "missing_symbol", message: "Pass ?symbol=EURUSD (or BTCUSDT / 600519.SH)." }, 400);

  const weight = isHistory ? 3 : 1;
  const auth = await authorizeAndBill(env, request, url, weight);
  if (auth.errorResponse) return auth.errorResponse;

  // Edge cache (keyed without API key — public market data only; quota already billed above)
  const cache = caches.default;
  const clean = new URL(url.toString());
  clean.searchParams.delete("api_key");
  clean.searchParams.sort();
  const cacheKey = new Request(clean.toString(), { method: "GET" });
  const hit = await cache.match(cacheKey);
  if (hit) {
    const cachedAt = Number(hit.headers.get("X-Cached-At") || 0);
    if (Date.now() - cachedAt < 60_000) {
      const h = new Headers(hit.headers);
      h.set("X-FinAPI-Cache", "HIT");
      return new Response(hit.body, { status: 200, headers: h });
    }
  }

  try {
    const payload = isHistory ? await fetchHistory(params.symbol, params.interval, params.limit) : await fetchQuote(params.symbol);
    const body = JSON.stringify({ ...payload, billed_tier: auth.tier });
    const h = new Headers({ "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    h.set("Cache-Control", "public, max-age=60");
    h.set("X-Cached-At", String(Date.now()));
    const toCache = new Response(body, { status: 200, headers: h });
    ctx.waitUntil(cache.put(cacheKey, toCache.clone()));
    const outH = new Headers(h);
    outH.delete("X-Cached-At");
    outH.set("X-FinAPI-Cache", "MISS");
    outH.set("Cache-Control", "no-store");
    return new Response(body, { status: 200, headers: outH });
  } catch (e) {
    if (hit) {
      const h = new Headers(hit.headers);
      h.set("Warning", '110 - "Response is stale; upstream unreachable"');
      h.set("X-FinAPI-Stale", "true");
      return new Response(hit.body, { status: 200, headers: h });
    }
    await refundBilling(env, auth);
    return jsonResponse({ error: "upstream_unavailable", message: "Market data feed temporarily unreachable. Retry shortly (no credits charged)." }, 503, { "Retry-After": "20" });
  }
}

async function handleEdgeMcp(request, env) {
  if (request.method === "GET") {
    return jsonResponse({ jsonrpc: "2.0", error: { code: -32000, message: "Use POST for stateless Streamable HTTP MCP requests." }, id: null }, 405);
  }
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  const apiKey = request.headers.get("X-API-Key") || new URL(request.url).searchParams.get("api_key");
  let rpc;
  try { rpc = await request.json(); } catch { return jsonResponse({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }, 400); }
  const method = rpc && rpc.method;
  const id = rpc && rpc.id !== undefined ? rpc.id : null;
  if (method === "notifications/initialized" || (typeof method === "string" && method.startsWith("notifications/"))) {
    return new Response(null, { status: 202, headers: { "Access-Control-Allow-Origin": "*" } });
  }
  if (method === "initialize") {
    return jsonResponse({
      jsonrpc: "2.0", id,
      result: {
        protocolVersion: (rpc.params && rpc.params.protocolVersion) || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "FinAPI", title: "FinAPI Market Data", version: "0.5.4" },
        instructions: "Use get_quote for FX, crypto, or China A-share spot quotes and get_history for OHLCV bars. Authenticate with X-API-Key header (instant free key: POST https://finapi-site.pages.dev/v1/keys/free).",
      }
    }, 200, { "Cache-Control": "no-store" });
  }
  if (method === "ping") return jsonResponse({ jsonrpc: "2.0", id, result: {} }, 200, { "Cache-Control": "no-store" });
  if (method === "tools/list") {
    return jsonResponse({
      jsonrpc: "2.0", id,
      result: {
        tools: [
          {
            name: "get_quote",
            description: "Get latest available quote for a currency pair (EURUSD), crypto pair (BTCUSDT), or China A-share (600519.SH). Costs 1 credit.",
            inputSchema: { type: "object", properties: { symbol: { type: "string", description: "Ticker such as EURUSD, BTCUSDT, 600519.SH" } }, required: ["symbol"] },
          },
          {
            name: "get_history",
            description: "Get historical OHLCV bars for a symbol. Costs 3 credits.",
            inputSchema: { type: "object", properties: { symbol: { type: "string", description: "Ticker symbol" }, interval: { type: "string", default: "1d" }, limit: { type: "number", default: 100 } }, required: ["symbol"] },
          },
        ],
      }
    }, 200, { "Cache-Control": "no-store" });
  }
  // Public tool discovery plus strictly rate-limited per-IP guest spot quotes (get_quote only) for instant try-before-key.
  if (!apiKey) {
    return handleGuestMcpCall(request, rpc, env);
  }
  if (method === "tools/call") {
    const name = rpc?.params?.name;
    const args = (rpc?.params?.arguments && typeof rpc.params.arguments === "object") ? rpc.params.arguments : {};
    const toolError = (text) => jsonResponse({
      jsonrpc: "2.0", id,
      result: { content: [{ type: "text", text }], isError: true },
    }, 200, { "Cache-Control": "no-store" });
    // Reject bad tool calls before billing so callers never pay for malformed requests.
    if (name !== "get_quote" && name !== "get_history") {
      return toolError("Unknown tool: " + String(name || "(missing)") + ". Use get_quote or get_history (no credits charged).");
    }
    if (typeof args.symbol !== "string" || !args.symbol.trim()) {
      return toolError("Missing symbol string (e.g. EURUSD, BTCUSDT, 600519.SH). No credits charged.");
    }
    const weight = name === "get_history" ? 3 : 1;
    const fakeReq = new Request(request.url, { headers: { "X-API-Key": apiKey } });
    const auth = await authorizeAndBill(env, fakeReq, new URL(request.url), weight);
    if (auth.errorResponse) {
      const msg = await auth.errorResponse.text();
      return toolError("Billing/auth error: " + msg);
    }
    try {
      const data = name === "get_history"
        ? await fetchHistory(args.symbol, args.interval || "1d", args.limit || 100)
        : await fetchQuote(args.symbol);
      return jsonResponse({
        jsonrpc: "2.0", id,
        result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false },
      }, 200, { "Cache-Control": "no-store" });
    } catch (e) {
      await refundBilling(env, auth);
      return toolError("Data fetch error: " + String(e.message || e) + " (no credits charged)");
    }
  }
  return jsonResponse({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } }, 200);
}

// ---------- Origin-proxy mode (used when user configures a real ORIGIN_URL and EDGE_NATIVE=false) ----------

async function isValidApiKeyOrigin(request, env) {
  const key = request.headers.get("X-API-Key") || new URL(request.url).searchParams.get("api_key");
  if (!key) return false;
  if (env.STRICT_EDGE_KEY_CHECK !== "true") return true;
  const bootstrap = (env.BOOTSTRAP_KEYS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (bootstrap.includes(key)) return true;
  if (env.API_KEYS_KV) return (await env.API_KEYS_KV.get(key)) !== null;
  return false;
}

function buildCacheKey(url) {
  const clean = new URL(url.toString());
  clean.searchParams.delete("api_key");
  clean.searchParams.sort();
  return new Request(clean.toString(), { method: "GET" });
}

async function fetchOrigin(env, request, url, originSecret) {
  const target = new URL(url.pathname + url.search, env.ORIGIN_URL);
  const apiKey = request.headers.get("X-API-Key") || url.searchParams.get("api_key");
  const headers = new Headers();
  if (apiKey) headers.set("X-API-Key", apiKey);
  const ct = request.headers.get("Content-Type");
  if (ct) headers.set("Content-Type", ct);
  headers.set("X-Origin-Secret", originSecret || "");
  headers.set("User-Agent", "FinAPI-Edge-Gateway/1.2");
  target.searchParams.delete("api_key");
  const init = { method: request.method, headers, redirect: "error", signal: AbortSignal.timeout(8000) };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.clone().arrayBuffer();
  return fetch(target.toString(), init);
}

function isCacheableMarketRequest(request, url) {
  if (request.method !== "GET") return false;
  if (url.pathname === "/healthz" || url.pathname === "/mcp" || isPrivatePassthrough(url)) return false;
  return MARKET_PREFIXES.some((p) => url.pathname.startsWith(p));
}

async function handleOriginProxy(request, url, env, ctx) {
  const isPublicPackageList = url.pathname === "/v1/packages";
  const isMcp = url.pathname === "/mcp";
  if (!isPublicPackageList && !(await isValidApiKeyOrigin(request, env))) {
    return jsonResponse({ error: "invalid_api_key", message: "Provide a valid X-API-Key header." }, 401);
  }
  if (isMcp || isPrivatePassthrough(url) || !isCacheableMarketRequest(request, url)) {
    try {
      const r = await fetchOrigin(env, request, url, env.ORIGIN_SECRET);
      const h = new Headers(r.headers);
      h.set("Cache-Control", "no-store");
      h.set("Access-Control-Allow-Origin", "*");
      return new Response(r.body, { status: r.status, headers: h });
    } catch (e) {
      return jsonResponse({ error: "origin_unavailable", message: "Upstream unreachable." }, 503, { "Retry-After": "20" });
    }
  }
  const cacheKey = buildCacheKey(url);
  const cache = caches.default;
  let cachedBackup = await cache.match(cacheKey);
  if (cachedBackup && Date.now() - Number(cachedBackup.headers.get("X-Cached-At") || 0) < 60_000) {
    const h = new Headers(cachedBackup.headers);
    h.set("X-FinAPI-Cache", "HIT");
    return new Response(cachedBackup.body, { status: 200, headers: h });
  }
  try {
    const r = await fetchOrigin(env, request, url, env.ORIGIN_SECRET);
    if (r.status === 200) {
      const h = new Headers(r.headers);
      h.set("Cache-Control", "public, max-age=86400");
      h.set("X-Cached-At", String(Date.now()));
      ctx.waitUntil(cache.put(cacheKey, new Response(r.clone().body, { status: 200, headers: h })));
      const outH = new Headers(r.headers);
      outH.set("X-FinAPI-Cache", "MISS");
      return new Response(r.body, { status: 200, headers: outH });
    }
    if (r.status < 500) return new Response(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("Content-Type") || "application/json" } });
  } catch (_) { /* fall to stale */ }
  if (cachedBackup) {
    const h = new Headers(cachedBackup.headers);
    h.set("X-FinAPI-Stale", "true");
    return new Response(cachedBackup.body, { status: 200, headers: h });
  }
  return jsonResponse({ error: "origin_unavailable", message: "Upstream temporarily unreachable." }, 503, { "Retry-After": "30" });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return jsonResponse({ status: "ok", edge: "cloudflare", mode: isEdgeNative(env) ? "edge-native" : "origin-proxy", ts: Date.now() });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "X-API-Key, Content-Type, Authorization",
        },
      });
    }

    // Internal admin endpoints (Bearer ORDER_ADMIN_TOKEN only)
    if (url.pathname === "/internal/orders") return handleAdminOrders(request, env);
    if (url.pathname === "/internal/codes") return handleInternalCodes(request, url, env);
    if (url.pathname === "/internal/stats") return handleInternalStats(request, env);
    if (url.pathname === "/internal/keys" && request.method === "POST") {
      if (!checkAdminToken(request, env)) return jsonResponse({ error: "unauthorized" }, 401);
      let b = {};
      try { b = await request.json(); } catch {}
      const k = await insertApiKey(env.DB, { note: b.note || "admin issued", credits: Number(b.credits || 0), days: Number(b.days || 0) });
      return jsonResponse({ api_key: k.api_key, credits_balance: k.credits_balance, credits_expire_at: k.credits_expire_at }, 201);
    }

    // Hard-block /v1/admin/* on public gateway
    if (url.pathname.startsWith("/v1/admin")) {
      return jsonResponse({ error: "not_found", message: "Not found" }, 404);
    }

    // Public self-service free API key endpoint
    if (url.pathname === "/v1/keys/free" && request.method === "POST") {
      return handleFreeKeyIssue(request, env);
    }

    // Order report ledger (KV)
    if (url.pathname === "/v1/orders/submit") {
      if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
      return handleOrderSubmit(request, env);
    }

    if (isEdgeNative(env)) {
      if (!env.DB) return jsonResponse({ error: "billing_db_not_bound" }, 503);
      if (url.pathname === "/mcp") return handleEdgeMcp(request, env);
      if (url.pathname === "/v1/billing/redeem" && request.method === "POST") return handleEdgeRedeem(request, env);
      if (url.pathname === "/v1/btc/orders" && request.method === "POST") return handleBtcCreateOrder(request, env);
      const btcStatusMatch = url.pathname.match(/^\/v1\/btc\/orders\/(btc_[0-9a-f]{24})$/);
      if (btcStatusMatch && request.method === "GET") return handleBtcOrderStatus(env, btcStatusMatch[1]);
      if (url.pathname === "/v1/billing/me" && request.method === "GET") return handleEdgeBillingMe(request, url, env);
      if (url.pathname === "/v1/packages") {
        return jsonResponse({ packages: Object.entries(PACK_CATALOG).map(([id, v]) => ({ id, ...v })), free_daily_limit: FREE_DAILY_LIMIT });
      }
      if (request.method === "GET") return handleEdgeMarketGet(request, url, env, ctx);
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }

    return handleOriginProxy(request, url, env, ctx);
  },
};
