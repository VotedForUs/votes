import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import fetchMock from "fetch-mock";
import { zipSync, strToU8 } from "fflate";
import { ZipUtils } from "./zip-utils.js";
import { sha256 } from "./source-ref.js";

const URL = "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/sconres/BILLSTATUS-119-sconres.zip";

describe("ZipUtils", () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    fetchMock.hardReset();
    originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock.fetchHandler as typeof fetch;
  });
  afterEach(() => {
    fetchMock.hardReset();
    globalThis.fetch = originalFetch;
  });

  it("readText decodes UTF-8 exactly, keeps a byte-order mark and skips folders", () => {
    const text = "﻿<a>Café — “quoted”</a>";
    const zip = zipSync({ "a.xml": strToU8(text), "dir/": new Uint8Array(), "b.txt": strToU8("b") });
    const files = ZipUtils.readText(zip);
    assert.deepEqual([...files.keys()].sort(), ["a.xml", "b.txt"]);
    assert.equal(files.get("a.xml"), text);
    assert.deepEqual([...ZipUtils.readText(zip, (n) => n.endsWith(".xml")).keys()], ["a.xml"]);
  });

  it("readText rejects text that is not UTF-8", () => {
    const zip = zipSync({ "bad.xml": new Uint8Array([0x3c, 0xff, 0x3e]) });
    assert.throws(() => ZipUtils.readText(zip));
  });

  it("downloadText returns the files and the archive's provenance (hash of its bytes)", async () => {
    const zip = zipSync({ "BILLSTATUS-119sconres2.xml": strToU8("<billStatus/>") });
    fetchMock.get(URL, { status: 200, body: zip });
    const { files, source } = await ZipUtils.downloadText(URL);
    assert.equal(files.get("BILLSTATUS-119sconres2.xml"), "<billStatus/>");
    assert.equal(source.url, URL);
    assert.equal(source.sha256, sha256(zip));
  });

  it("downloadText throws with the status on an HTTP error", async () => {
    fetchMock.get(URL, { status: 404 });
    await assert.rejects(ZipUtils.downloadText(URL), (e: Error & { status?: number }) => e.status === 404);
  });
});
