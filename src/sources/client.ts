/**
 * Fetches official documents and records their provenance.
 *
 * Every body is cached on disk as received, beside a `.meta.json` holding the
 * URL (without any API key), the retrieval time and the SHA-256 of the body.
 * That record becomes a `SourceRef` on every file built from the document.
 *
 * Cache policy is chosen per call: immutable documents (a roll call's XML) are
 * fetched once; lists that change (a chamber's vote index) pass `refresh`.
 * 429 and 5xx responses and network failures are retried with backoff.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { SourceRef } from "../model/types.js";

/** A fetched document and its provenance. */
export interface FetchedSource {
  body: string;
  ref: SourceRef;
  fromCache: boolean;
}

/** Per-call options. */
export interface GetOptions {
  /** Skip the cache and fetch again (the result is cached) */
  refresh?: boolean;
  /** Fetch again when the cached copy is older than this */
  maxAgeMs?: number;
  /** Extra request headers */
  headers?: Record<string, string>;
  /**
   * Checks a fetched body before it is cached. A body that fails (for example
   * an HTML "not available" page served for a vote not yet published) raises
   * {@link SourceUnavailableError} and is not cached.
   */
  accept?: (body: string) => boolean;
}

/** Client options. */
export interface SourceClientOptions {
  /** Root of the source cache (bodies + metadata) */
  cacheDir: string;
  /** Congress.gov API key; required only for `congress*` calls */
  congressApiKey?: string;
  fetch?: typeof fetch;
  /** Clock, for tests */
  now?: () => Date;
  /** Sleep between retries, for tests */
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per request (default 4) */
  attempts?: number;
  /**
   * Minimum milliseconds between requests to one host. Congress.gov allows
   * 5,000 requests an hour per key, so it defaults to 750 ms there and 100 ms
   * for senate.gov. The defaults apply only to the real `fetch`; a client
   * given a `fetch` (tests) is unthrottled unless this is set.
   */
  minIntervalMs?: Record<string, number>;
}

const DEFAULT_MIN_INTERVAL_MS: Record<string, number> = { "api.congress.gov": 750, "www.senate.gov": 100 };

/** An HTTP failure with its status. */
export class SourceHttpError extends Error {
  constructor(public readonly url: string, public readonly status: number) {
    super(`HTTP ${status} for ${url}`);
    this.name = "SourceHttpError";
  }
}

/** A document that answered but is not (yet) the expected content. */
export class SourceUnavailableError extends Error {
  constructor(public readonly url: string) {
    super(`Not available: ${url}`);
    this.name = "SourceUnavailableError";
  }
}

/** senate.gov rejects requests without browser-like headers. */
export const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
};

/**
 * Whether a status is worth retrying: rate limits (429), server errors, and
 * 403, which senate.gov's bot protection returns for a few seconds under load.
 */
const retryable = (status: number): boolean => status === 403 || status === 429 || status >= 500;

const CONGRESS_API = "https://api.congress.gov/v3";

/**
 * Hex SHA-256 of a string's UTF-8 bytes.
 *
 * @param body Text
 * @returns Hex digest
 */
export function sha256(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/**
 * Cache path for a URL: host and path mirrored as directories, query folded
 * into the file name (sorted, so parameter order does not matter).
 *
 * @param cacheDir Cache root
 * @param url Recorded URL (no API key)
 * @returns Path without extension
 */
export function cachePathFor(cacheDir: string, url: string): string {
  const u = new URL(url);
  const params = [...u.searchParams.entries()].filter(([k]) => k !== "format").sort(([a], [b]) => a.localeCompare(b));
  const query = params.map(([k, v]) => `${k}-${v}`).join("_").replace(/[^A-Za-z0-9_.-]/g, "_");
  const clean = u.pathname.replace(/^\/+/, "").replace(/[^A-Za-z0-9/_.-]/g, "_").replace(/\/$/, "") || "index";
  return path.join(cacheDir, u.hostname, query ? `${clean}__${query}` : clean);
}

/** Fetches and caches official documents. */
export class SourceClient {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly attempts: number;
  /** Network requests made (cache hits excluded) */
  requests = 0;
  private readonly lastRequestAt = new Map<string, number>();

  constructor(private readonly options: SourceClientOptions) {
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.attempts = options.attempts ?? 4;
  }

  /**
   * Fetches a document, from cache when allowed.
   *
   * @param url URL to record and cache under (no API key)
   * @param options Cache policy and headers
   * @param requestUrl URL actually requested, when it differs (carries the API key)
   * @returns Body and provenance
   */
  async get(url: string, options: GetOptions = {}, requestUrl = url): Promise<FetchedSource> {
    const base = cachePathFor(this.options.cacheDir, url);
    const bodyPath = `${base}.body`;
    const metaPath = `${base}.meta.json`;
    if (!options.refresh && fs.existsSync(bodyPath) && fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SourceRef;
      const age = this.now().getTime() - Date.parse(meta.retrieved);
      const body = fs.readFileSync(bodyPath, "utf8");
      if ((options.maxAgeMs === undefined || age < options.maxAgeMs) && (!options.accept || options.accept(body))) {
        return { body, ref: meta, fromCache: true };
      }
    }
    const body = await this.fetchWithRetry(requestUrl, options.headers);
    if (options.accept && !options.accept(body)) throw new SourceUnavailableError(url);
    const ref: SourceRef = { url, retrieved: this.now().toISOString(), sha256: sha256(body) };
    fs.mkdirSync(path.dirname(bodyPath), { recursive: true });
    fs.writeFileSync(bodyPath, body);
    fs.writeFileSync(metaPath, JSON.stringify(ref, null, 2));
    return { body, ref, fromCache: false };
  }

  /**
   * Fetches a Congress.gov API path as JSON.
   *
   * @param apiPath e.g. `/house-vote/119/2`
   * @param params Query parameters (no `api_key`, no `format`)
   * @param options Cache policy
   * @returns Parsed body and provenance
   */
  async congress<T>(apiPath: string, params: Record<string, string | number | undefined> = {}, options: GetOptions = {}): Promise<{ data: T; ref: SourceRef; fromCache: boolean }> {
    const recorded = new URL(`${CONGRESS_API}${apiPath}`);
    recorded.searchParams.set("format", "json");
    for (const [k, v] of Object.entries(params)) if (v !== undefined) recorded.searchParams.set(k, String(v));
    const request = new URL(recorded);
    if (!this.options.congressApiKey) throw new Error("CONGRESS_API_KEY is required for Congress.gov requests");
    request.searchParams.set("api_key", this.options.congressApiKey);
    const fetched = await this.get(recorded.toString(), options, request.toString());
    return { data: JSON.parse(fetched.body) as T, ref: fetched.ref, fromCache: fetched.fromCache };
  }

  /**
   * Every item of a paged Congress.gov list (250 per page).
   *
   * @param apiPath List path
   * @param key Name of the array in the response (e.g. `houseRollCallVotes`)
   * @param params Extra query parameters
   * @param options Cache policy, applied to every page
   * @returns All items and the provenance of every page
   */
  async congressList<T>(apiPath: string, key: string, params: Record<string, string | number | undefined> = {}, options: GetOptions = {}): Promise<{ items: T[]; refs: SourceRef[] }> {
    const items: T[] = [];
    const refs: SourceRef[] = [];
    for (let offset = 0; ; offset += 250) {
      const page = await this.congress<Record<string, unknown>>(apiPath, { ...params, offset, limit: 250 }, options);
      const batch = (page.data[key] as T[] | undefined) ?? [];
      items.push(...batch);
      refs.push(page.ref);
      const pagination = page.data.pagination as { next?: string } | undefined;
      if (!pagination?.next || batch.length === 0) break;
    }
    return { items, refs };
  }

  /**
   * Downloads a binary file (a portrait) once; later calls return the cached path.
   *
   * @param url URL
   * @param target File to write
   * @returns True when the file exists afterwards
   */
  async download(url: string, target: string): Promise<boolean> {
    if (fs.existsSync(target)) return true;
    await this.throttle(url);
    this.requests++;
    const res = await this.fetchFn(url, { headers: BROWSER_HEADERS });
    if (!res.ok) return false;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
    return true;
  }

  private async throttle(url: string): Promise<void> {
    const host = new URL(url).hostname;
    const gap = this.options.minIntervalMs?.[host] ?? (this.options.fetch ? 0 : DEFAULT_MIN_INTERVAL_MS[host] ?? 0);
    if (!gap) return;
    const last = this.lastRequestAt.get(host) ?? 0;
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequestAt.set(host, Date.now());
  }

  private async fetchWithRetry(url: string, headers?: Record<string, string>): Promise<string> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        await this.throttle(url);
        this.requests++;
        const res = await this.fetchFn(url, headers ? { headers } : undefined);
        if (res.ok) return await res.text();
        const redacted = url.replace(/api_key=[^&]+/, "api_key=***");
        if (!retryable(res.status)) throw new SourceHttpError(redacted, res.status);
        lastError = new SourceHttpError(redacted, res.status);
      } catch (error) {
        if (error instanceof SourceHttpError && !retryable(error.status)) throw error;
        lastError = error;
      }
      if (attempt < this.attempts) await this.sleep(lastError instanceof SourceHttpError && lastError.status === 429 ? 60_000 * attempt : 1000 * 4 ** (attempt - 1));
    }
    throw lastError;
  }
}
