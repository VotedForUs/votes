import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { isRetryableStatus, publicUrl, retryDelayMs, sha256, sourceRefFor, withRetry } from "./source-ref.js";

describe("source-ref", () => {
  it("strips the API key and sorts the query", () => {
    assert.equal(publicUrl("https://api.congress.gov/v3/bill/119?limit=250&api_key=SECRET&format=json"), "https://api.congress.gov/v3/bill/119?format=json&limit=250");
  });

  it("hashes the body as received", () => {
    const ref = sourceRefFor("https://x.test/a?api_key=k", "<x/>", new Date("2026-12-06T00:00:00Z"));
    assert.deepEqual(ref, { url: "https://x.test/a", retrieved: "2026-12-06T00:00:00.000Z", sha256: sha256("<x/>") });
    assert.equal(sha256("<x/>").length, 64);
  });

  it("retries 403, 429 and 5xx, not 404", async () => {
    assert.deepEqual([403, 429, 500, 503, 404, 400, undefined].map(isRetryableStatus), [true, true, true, true, false, false, false]);
    assert.deepEqual([retryDelayMs(1, 429), retryDelayMs(1, 503), retryDelayMs(2, 403)], [60_000, 1000, 4000]);
    const waits: number[] = [];
    let n = 0;
    const result = await withRetry(async () => {
      n++;
      if (n < 3) throw Object.assign(new Error("x"), { status: n === 1 ? 403 : 503 });
      return "ok";
    }, { attempts: 4, sleep: async (ms) => void waits.push(ms) });
    assert.equal(result, "ok");
    assert.deepEqual(waits, [1000, 4000]);
    await assert.rejects(withRetry(async () => { throw Object.assign(new Error("gone"), { status: 404 }); }, { attempts: 4, sleep: async () => {} }), /gone/);
  });

  it("sha256 hashes raw bytes the same as the text they decode to", () => {
    const text = "Café — “quoted”";
    assert.equal(sha256(new TextEncoder().encode(text)), sha256(text));
  });
});
