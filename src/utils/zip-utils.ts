/**
 * Downloads a zip archive and reads its text files, for bulk sources such as
 * GovInfo's Bill Status repository (one zip per bill type and Congress).
 *
 * Nothing is cached: a bulk zip is the cheap way to get every file at once,
 * so it is downloaded fresh on each run.
 */
import { unzipSync } from "fflate";
import type { SourceRef } from "../api-congress-gov/abstract-api.types.js";
import { type RetryPolicy, sourceRefFor, withRetry } from "./source-ref.js";

/** A downloaded zip's text files. */
export interface ZipTextResult {
  /** File name inside the archive → its text, bytes decoded as UTF-8 exactly (a byte-order mark is kept) */
  files: Map<string, string>;
  /** Provenance of the archive itself (its SHA-256 covers the zip bytes) */
  source: SourceRef;
}

/** Options for {@link ZipUtils.downloadText}. */
export interface ZipDownloadOptions {
  /** Keep only files whose name passes (default: every file) */
  include?: (name: string) => boolean;
  /** Retry policy for the download */
  retry?: RetryPolicy;
  /** Extra request headers */
  headers?: Record<string, string>;
}

const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Zip downloads.
 */
export class ZipUtils {
  /**
   * Downloads a zip and decodes the files it contains as text.
   *
   * @param url Archive URL
   * @param options Which files to keep, retries, headers
   * @returns Files and the archive's provenance
   */
  static async downloadText(url: string, options: ZipDownloadOptions = {}): Promise<ZipTextResult> {
    console.log(`📥 Downloading ${url}`);
    const bytes = await withRetry(async () => {
      const response = await fetch(url, { headers: { "User-Agent": "votedforus-votes (+https://github.com/VotedForUs/votes)", ...options.headers } });
      if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}: ${response.statusText} (${url})`), { status: response.status });
      return new Uint8Array(await response.arrayBuffer());
    }, options.retry);
    const files = ZipUtils.readText(bytes, options.include);
    return { files, source: sourceRefFor(url, bytes) };
  }

  /**
   * Decodes the files in zip bytes as text.
   *
   * @param bytes Zip archive
   * @param include Keep only files whose name passes (default: every file)
   * @returns File name → text
   */
  static readText(bytes: Uint8Array, include: (name: string) => boolean = () => true): Map<string, string> {
    const entries = unzipSync(bytes, { filter: (f) => !f.name.endsWith("/") && include(f.name) });
    const files = new Map<string, string>();
    for (const [name, data] of Object.entries(entries)) files.set(name, DECODER.decode(data));
    return files;
  }
}
