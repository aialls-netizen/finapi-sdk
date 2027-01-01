import { test } from "node:test";
import assert from "node:assert/strict";
import { FinAPIClient, FinAPIError } from "../dist/index.js";

test("encodes market data queries and supplies the key only in a header", async () => {
  const requests = [];
  const api = new FinAPIClient({
    baseUrl: "https://api.test/",
    apiKey: "test-key",
    fetch: async (url, init) => {
      requests.push(new Request(url, init));
      return new Response('{"price":1.1}');
    },
  });
  assert.deepEqual(await api.quote("A+B", "fx"), { price: 1.1 });
  await api.history("EURUSD");
  await api.history("ABC", { interval: "1h", limit: 4 });
  await api.usage();
  assert.deepEqual(requests.map(r => r.url), [
    "https://api.test/api/quote?symbol=A%2BB&market=fx",
    "https://api.test/api/history?symbol=EURUSD&interval=1d&limit=100",
    "https://api.test/api/history?symbol=ABC&interval=1h&limit=4",
    "https://api.test/v1/billing/me",
  ]);
  for (const r of requests) {
    assert.equal(r.method, "GET");
    assert.equal(r.headers.get("X-API-Key"), "test-key");
    assert.equal(r.body, null);
  }
});

test("redeems without an existing key and keeps the code out of the URL", async () => {
  const api = new FinAPIClient({
    fetch: async (url, init) => {
      assert.equal(url, "https://finapi-site.pages.dev/v1/billing/redeem");
      assert.equal(init.method, "POST");
      assert.equal(init.headers.get("content-type"), "application/json");
      assert.equal(init.headers.has("X-API-Key"), false);
      assert.deepEqual(JSON.parse(init.body), { code: "sample" });
      return new Response('{"redeemed":true}');
    },
  });
  assert.deepEqual(await api.redeem("sample"), { redeemed: true });
});

test("preserves API errors and gateway status codes", async () => {
  const api = new FinAPIClient({
    fetch: async () => new Response('{"error":"quota","message":"Limit reached"}', { status: 402 }),
  });
  await assert.rejects(api.usage(), { name: "FinAPIError", status: 402, code: "quota", message: "Limit reached" });
  const bad = new FinAPIClient({ fetch: async () => new Response("Unavailable", { status: 502 }) });
  await assert.rejects(bad.quote("EURUSD"), e => e instanceof FinAPIError && e.status === 502);
});
