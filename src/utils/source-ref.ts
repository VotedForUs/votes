/**
 * Provenance of fetched documents, shared by `fetchUtils` (Congress.gov),
 * `XmlUtils` (senate.gov) and `YamlUtils` (congress-legislators).
 *
 * Each cached document gets a sidecar `{cacheFile}.source` (JSON) holding its
 * {@link SourceRef}: the URL without credentials, when it was retrieved, and
 * the SHA-256 of the response body exactly as received. Caches re-serialise
 * some bodies (JSON, YAML), so the hash is taken before that and kept here.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { SourceRef } from "../api-congress-gov/abstract-api.types.js";

/**
 * SHA-256 of a response body.
 *
 * @param body Body as received: text, or raw bytes for a binary download
 * @returns Hex digest
 */
export function sha256(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * A URL as recorded in provenance: no `api_key`, query parameters sorted.
 *
 * @param url Request URL
 * @returns URL safe to publish
 */
export function publicUrl(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("api_key");
  u.searchParams.sort();
  return u.toString();
}

/**
 * Builds a source reference for a body just received.
 *
 * @param url Request URL (credentials are stripped)
 * @param body Body as received: text, or raw bytes for a binary download
 * @param now Retrieval time
 * @returns Source reference
 */
export function sourceRefFor(url: string, body: string | Uint8Array, now: Date = new Date()): SourceRef {
  return { url: publicUrl(url), retrieved: now.toISOString(), sha256: sha256(body) };
}

/**
 * Path of a cache file's provenance sidecar.
 *
 * @param cachePath Cache file
 * @returns Sidecar path
 */
export function sourceSidecarPath(cachePath: string): string {
  return `${cachePath}.source`;
}

/**
 * Writes a cache file's provenance sidecar.
 *
 * @param cachePath Cache file
 * @param source Source reference
 * @param fsModule fs (tests)
 */
export function writeSourceSidecar(cachePath: string, source: SourceRef, fsModule: typeof fs = fs): void {
  fsModule.writeFileSync(sourceSidecarPath(cachePath), JSON.stringify(source));
}

/**
 * Reads a cache file's provenance sidecar.
 *
 * @param cachePath Cache file
 * @param fsModule fs (tests)
 * @returns The source reference, or undefined when the cache predates provenance
 */
export function readSourceSidecar(cachePath: string, fsModule: typeof fs = fs): SourceRef | undefined {
  try {
    return JSON.parse(fsModule.readFileSync(sourceSidecarPath(cachePath), "utf8")) as SourceRef;
  } catch {
    return undefined;
  }
}

/**
 * Status codes worth retrying: rate limits (429), server errors, and 403,
 * which senate.gov's bot protection returns for a few seconds under load.
 *
 * @param status HTTP status
 * @returns True to retry
 */
export function isRetryableStatus(status: number | undefined): boolean {
  return status === 403 || status === 429 || (status !== undefined && status >= 500);
}

/** Retry policy for a download. */
export interface RetryPolicy {
  /** Total attempts (1 = no retry) */
  attempts: number;
  /** Waits between attempts (tests pass a no-op) */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Wait before retry `attempt` (1-based): a minute per attempt for 429, else 1 s, 4 s, 16 s…
 *
 * @param attempt Attempt that just failed
 * @param status Its status
 * @returns Milliseconds
 */
export function retryDelayMs(attempt: number, status: number | undefined): number {
  return status === 429 ? 60_000 * attempt : 1000 * 4 ** (attempt - 1);
}

/**
 * Runs a request with retries on retryable statuses.
 *
 * @param run The request; throws an error with `status` on HTTP failure
 * @param policy Retry policy (omit for a single attempt)
 * @returns The request's result
 */
export async function withRetry<T>(run: () => Promise<T>, policy?: RetryPolicy): Promise<T> {
  const attempts = Math.max(1, policy?.attempts ?? 1);
  const sleep = policy?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (attempt >= attempts || !isRetryableStatus(status)) throw error;
      await sleep(retryDelayMs(attempt, status));
    }
  }
}
