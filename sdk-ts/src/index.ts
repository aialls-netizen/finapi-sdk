export interface FinAPIOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

export class FinAPIError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "FinAPIError";
  }
}

export class FinAPIClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(options: FinAPIOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://finapi-site.pages.dev").replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    const maxRetries = options.maxRetries ?? 0;

    this.maxRetries = Number.isSafeInteger(maxRetries) && maxRetries >= 0
      ? maxRetries
      : 0;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
  }

  quote(symbol: string, market?: string) {
    const params = new URLSearchParams({ symbol });
    if (market) params.set("market", market);
    return this.request("/api/quote?" + params);
  }

  history(symbol: string, { interval = "1d", limit = 100 } = {}) {
    const params = new URLSearchParams({ symbol, interval, limit: String(limit) });
    return this.request("/api/history?" + params);
  }

  usage() {
    return this.request("/v1/billing/me");
  }

  redeem(code: string) {
    return this.request("/v1/billing/redeem", { code });
  }

  private retryDelay(response: Response, attempt: number): number | null {
    if (![429, 502, 503, 504].includes(response.status) || attempt >= this.maxRetries) {
      return null;
    }

    const retryAfter = response.headers.get("Retry-After");

    if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
      return Number(retryAfter) * 1000;
    }

    return Math.min(this.retryBaseDelayMs * 2 ** attempt, 5000);
  }

  private async request(path: string, payload?: { code: string }): Promise<Record<string, unknown>> {
    const headers = new Headers({ Accept: "application/json" });
    if (this.apiKey) headers.set("X-API-Key", this.apiKey);
    if (payload) headers.set("Content-Type", "application/json");
    let response: Response;

    for (let attempt = 0; ; attempt++) {
      response = await this.fetcher(this.baseUrl + path, {
        method: payload ? "POST" : "GET",
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
      });

      const delay = this.retryDelay(response, attempt);

      if (delay === null) {
        break;
      }

      await response.body?.cancel();

      await new Promise<void>(resolve => setTimeout(resolve, delay));
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new FinAPIError(`Non-JSON response (HTTP ${response.status})`, response.status);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new FinAPIError(`Unexpected response (HTTP ${response.status})`, response.status);
    }
    const result = data as Record<string, unknown>;
    if (!response.ok) {
      throw new FinAPIError(
        typeof result.message === "string" ? result.message : `HTTP ${response.status}`,
        response.status,
        typeof result.error === "string" ? result.error : undefined,
      );
    }
    return result;
  }
}
