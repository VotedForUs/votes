import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { createTempFs } from "../test-utils/temp-fs.js";
import { cachePathFor, sha256, SourceClient, SourceHttpError, SourceUnavailableError } from "./client.js";

const sandbox = createTempFs();
const R = sandbox.root;

/** A scripted fetch: answers each call with the next queued response. */
function scriptedFetch(responses: Array<{ status: number; body: string }>) {
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> | undefined });
    const next = responses.shift();
    if (!next) throw new Error("no response queued");
    return new Response(next.body, { status: next.status });
  }) as typeof fetch;
  return { fn, calls };
}

describe("SourceClient", () => {
  beforeEach(() => sandbox.mount({ [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  const now = () => new Date("2026-12-06T12:00:00Z");

  it("caches the body with provenance and serves it again", async () => {
    const f = scriptedFetch([{ status: 200, body: "<x/>" }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now });
    const first = await client.get("https://www.senate.gov/a.xml");
    const second = await client.get("https://www.senate.gov/a.xml");
    assert.equal(first.fromCache, false);
    assert.equal(second.fromCache, true);
    assert.deepEqual(second.ref, { url: "https://www.senate.gov/a.xml", retrieved: "2026-12-06T12:00:00.000Z", sha256: sha256("<x/>") });
    assert.equal(f.calls.length, 1);
  });

  it("refetches on refresh and when older than maxAgeMs", async () => {
    const f = scriptedFetch([{ status: 200, body: "1" }, { status: 200, body: "2" }, { status: 200, body: "3" }]);
    let t = Date.parse("2026-12-06T12:00:00Z");
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now: () => new Date(t) });
    await client.get("https://x.test/a");
    assert.equal((await client.get("https://x.test/a", { refresh: true })).body, "2");
    t += 60_000;
    assert.equal((await client.get("https://x.test/a", { maxAgeMs: 120_000 })).body, "2");
    assert.equal((await client.get("https://x.test/a", { maxAgeMs: 30_000 })).body, "3");
  });

  it("never caches a body that fails accept", async () => {
    const f = scriptedFetch([{ status: 200, body: "<html>moved</html>" }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now });
    await assert.rejects(client.get("https://x.test/v.xml", { accept: (b) => b.startsWith("<vote") }), SourceUnavailableError);
    assert.equal(fs.existsSync(`${cachePathFor(`${R}/cache`, "https://x.test/v.xml")}.body`), false);
  });

  it("retries 429 (waiting a minute), 403 and 5xx, but not 404", async () => {
    const sleeps: number[] = [];
    const f = scriptedFetch([{ status: 429, body: "" }, { status: 403, body: "" }, { status: 503, body: "" }, { status: 200, body: "ok" }, { status: 404, body: "" }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now, sleep: async (ms) => void sleeps.push(ms) });
    assert.equal((await client.get("https://x.test/r")).body, "ok");
    assert.deepEqual(sleeps, [60_000, 4000, 16_000]);
    await assert.rejects(client.get("https://x.test/missing"), (e: unknown) => e instanceof SourceHttpError && e.status === 404);
  });

  it("sends the API key but records and caches the URL without it", async () => {
    const f = scriptedFetch([{ status: 200, body: JSON.stringify({ ok: true }) }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now, congressApiKey: "SECRET" });
    const res = await client.congress<{ ok: boolean }>("/house-vote/119/2/123", { limit: 500 });
    assert.match(f.calls[0].url, /api_key=SECRET/);
    assert.equal(res.ref.url, "https://api.congress.gov/v3/house-vote/119/2/123?format=json&limit=500");
    assert.equal(res.data.ok, true);
    const cached = fs.readFileSync(`${cachePathFor(`${R}/cache`, res.ref.url)}.meta.json`, "utf8");
    assert.doesNotMatch(cached, /SECRET/);
  });

  it("downloads a binary once", async () => {
    const f = scriptedFetch([{ status: 200, body: "JPEG" }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now });
    assert.equal(await client.download("https://x.test/p.jpg", `${R}/out/p.jpg`), true);
    assert.equal(await client.download("https://x.test/p.jpg", `${R}/out/p.jpg`), true);
    assert.equal(fs.readFileSync(`${R}/out/p.jpg`, "utf8"), "JPEG");
    assert.equal(f.calls.length, 1);
  });

  it("spaces requests to one host", async () => {
    const f = scriptedFetch([{ status: 200, body: "a" }, { status: 200, body: "b" }]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now, minIntervalMs: { "x.test": 40 } });
    const t0 = Date.now();
    await client.get("https://x.test/1");
    await client.get("https://x.test/2");
    assert.ok(Date.now() - t0 >= 35);
  });

  it("requires a key for Congress.gov", async () => {
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: scriptedFetch([]).fn, now });
    await assert.rejects(client.congress("/bill"), /CONGRESS_API_KEY/);
  });

  it("pages through lists until there is no next page", async () => {
    const page = (items: number[], next?: string) => ({ status: 200, body: JSON.stringify({ things: items, pagination: next ? { next } : {} }) });
    const f = scriptedFetch([page([1, 2], "n"), page([3])]);
    const client = new SourceClient({ cacheDir: `${R}/cache`, fetch: f.fn, now, congressApiKey: "k" });
    const { items, refs } = await client.congressList<number>("/things", "things");
    assert.deepEqual(items, [1, 2, 3]);
    assert.equal(refs.length, 2);
    assert.match(f.calls[1].url, /offset=250/);
  });

  it("folds the query into the cache file name, ignoring order and format", () => {
    assert.equal(cachePathFor("/c", "https://api.congress.gov/v3/bill/119?format=json&offset=0&limit=250"), "/c/api.congress.gov/v3/bill/119__limit-250_offset-0");
    assert.equal(cachePathFor("/c", "https://www.senate.gov/a/b.xml"), "/c/www.senate.gov/a/b.xml");
  });
});
