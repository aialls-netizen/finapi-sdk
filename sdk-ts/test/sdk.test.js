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

test("does not retry a 503 by default", async () => {
  let calls = 0;

  const api = new FinAPIClient({
    fetch: async () => {
      calls++;
      return new Response(
        '{"error":"unavailable","message":"Service unavailable"}',
        { status: 503 }
      );
    },
  });

  await assert.rejects(api.usage(), {
    name: "FinAPIError",
    status: 503,
    code: "unavailable",
  });

  assert.equal(calls, 1);
});

test("retries a 429 and succeeds on the second attempt", async () => {
  let calls = 0;

  const api = new FinAPIClient({
    maxRetries: 1,
    retryBaseDelayMs: 1,
    fetch: async () => {
      calls++;

      if (calls === 1) {
        return new Response(
          '{"error":"rate_limit","message":"Too many requests"}',
          { status: 429 }
        );
      }

      return new Response(
        '{"price":100}',
        { status: 200 }
      );
    },
  });

  const result = await api.quote("AAPL");

  assert.deepEqual(result, { price: 100 });
  assert.equal(calls, 2);
});

test("honours the Retry-After header", async () => {
  let calls = 0;

  const api = new FinAPIClient({
    maxRetries: 1,
    retryBaseDelayMs: 1,
    fetch: async () => {
      calls++;

      if (calls === 1) {
        return new Response(
          '{"error":"rate_limit","message":"Too many requests"}',
          {
            status: 429,
            headers: { "Retry-After": "1" },
          }
        );
      }

      return new Response('{"price":100}', { status: 200 });
    },
  });

  const start = performance.now();

  const result = await api.quote("AAPL");

  const elapsed = performance.now() - start;

  assert.deepEqual(result, { price: 100 });
  assert.equal(calls, 2);
  assert.ok(elapsed >= 950);
});

test("never retries a 401 even when retries are enabled", async () => {
  let calls = 0;

  const api = new FinAPIClient({
    maxRetries: 3,
    retryBaseDelayMs: 1,
    fetch: async () => {
      calls++;

      return new Response(
        '{"error":"unauthorized","message":"Invalid API key"}',
        { status: 401 }
      );
    },
  });

  await assert.rejects(api.usage(), {
    name: "FinAPIError",
    status: 401,
    code: "unauthorized",
  });

  assert.equal(calls, 1);
});

test("exhausts retries on a persistent 503 and preserves the error", async () => {
  let calls = 0;

  const api = new FinAPIClient({
    maxRetries: 2,
    retryBaseDelayMs: 1,
    fetch: async () => {
      calls++;

      return new Response(
        '{"error":"unavailable","message":"Service unavailable"}',
        { status: 503 }
      );
    },
  });

  await assert.rejects(api.usage(), {
    name: "FinAPIError",
    status: 503,
    code: "unavailable",
    message: "Service unavailable",
  });

  assert.equal(calls, 3);
});

test("invalid retry counts disable retries", async () => {
  for (const maxRetries of [NaN, Infinity, -1, 1.5]) {
    let calls = 0;

    const api = new FinAPIClient({
      maxRetries,
      retryBaseDelayMs: 1,
      fetch: async () => {
        calls++;

        if (calls > 1) {
          throw new Error("Unexpected retry");
        }

        return new Response(
          '{"error":"unavailable"}',
          { status: 503 }
        );
      },
    });

    await assert.rejects(api.usage(), {
      name: "FinAPIError",
      status: 503,
    });

    assert.equal(calls, 1);
  }
});
