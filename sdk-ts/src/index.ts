export interface FinAPIOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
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

  constructor(options: FinAPIOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://finapi-site.pages.dev").replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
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

  private async request(path: string, payload?: { code: string }): Promise<Record<string, unknown>> {
    const headers = new Headers({ Accept: "application/json" });
    if (this.apiKey) headers.set("X-API-Key", this.apiKey);
    if (payload) headers.set("Content-Type", "application/json");
    const response = await this.fetcher(this.baseUrl + path, {
      method: payload ? "POST" : "GET",
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
    });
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
