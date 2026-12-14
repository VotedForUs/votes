import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import fetchMock from "fetch-mock";
import { zipSync, strToU8 } from "fflate";
import { fixtureJson, fixtureText } from "../test-utils/fixtures.js";
import { sha256 } from "../utils/source-ref.js";
import { billId, amendmentId } from "../congress/ids.js";
import { billStatusFileUrl, billStatusTypes, billStatusZipUrl, downloadBillStatus, parseBillStatus, type BillStatusRecord } from "./bill-status.js";

/**
 * The parity fixtures pair a Bill Status file from GovInfo with the Congress.gov
 * API responses for the same bill, both fetched on 2026-12-14
 * (src/fixtures/govinfo/, src/fixtures/congress/). The converted file must
 * equal the API response except for the differences between the two sources
 * listed here, each checked on its own below.
 */
const BILLS = [
  ["hr", "5235"],
  ["sres", "954"],
  ["hjres", "229"],
  ["s", "1582"],
] as const;

const SOURCE = { url: "https://example.test/x.xml", retrieved: "2026-12-14T00:00:00.000Z", sha256: "0" };

/**
 * Reads an API fixture without its fixture note, request echo and pagination.
 *
 * @param name File under src/fixtures/congress/
 * @returns The response body
 */
function api<T = any>(name: string): T {
  const d = fixtureJson<Record<string, unknown>>(`congress/${name}`);
  delete d._fixture;
  delete d.request;
  delete d.pagination;
  return d as T;
}

/**
 * Converts a Bill Status fixture.
 *
 * @param type Bill type
 * @param number Bill number
 * @returns The record
 */
function bulk(type: string, number: string): BillStatusRecord {
  const record = parseBillStatus(fixtureText(`govinfo/BILLSTATUS-119${type}${number}.xml`), SOURCE);
  assert.ok(record, `${type}${number} parses`);
  return record;
}

/**
 * Removes a key from an object and returns the object (for building expectations).
 *
 * @param o Object
 * @param keys Keys to remove
 * @returns `o`
 */
function without<T extends object>(o: T, ...keys: string[]): T {
  const copy = structuredClone(o) as Record<string, unknown>;
  for (const k of keys) delete copy[k];
  return copy as T;
}

describe("parseBillStatus: same shapes and values as the Congress.gov API", () => {
  for (const [t, n] of BILLS) {
    const id = `bill-119-${t}-${n}`;

    it(`${t}${n}: detail`, () => {
      const got = bulk(t, n).detail;
      const want = api(`${id}.json`).bill;
      // Source differences: the record may be newer in the API (checked below);
      // GovInfo's CDATA statement text has no line breaks; the S. 1582 fixture keeps 2 of its 130 amendments.
      const drop = ["updateDate", "updateDateIncludingText", "constitutionalAuthorityStatementText", "amendments"];
      assert.deepEqual(without(got, ...drop), without(want, ...drop));
      assert.equal(got.constitutionalAuthorityStatementText?.replace(/\s/g, ""), want.constitutionalAuthorityStatementText?.replace(/\s/g, ""));
      assert.ok(got.updateDate! <= want.updateDate, "the bulk record is never newer than the API's");
    });

    it(`${t}${n}: actions, titles, summaries`, () => {
      const got = bulk(t, n);
      const current = got.detail.updateDate === api(`${id}.json`).bill.updateDate;
      if (current) assert.deepEqual(got.actions, api(`${id}-actions.json`).actions);
      else assert.equal(got.actions.length, api(`${id}-actions.json`).actions.length);
      assert.deepEqual(got.titles, api(`${id}-titles.json`).titles);
      assert.deepEqual(got.summaries, api(`${id}-summaries.json`).summaries);
    });

    it(`${t}${n}: related bills (the API sends number as a number, its type says string)`, () => {
      const want = api(`${id}-related.json`).relatedBills.map((r: { number: unknown }) => ({ ...r, number: String(r.number) }));
      assert.deepEqual(bulk(t, n).related, want);
    });
  }

  it("hr5235: an older bulk record lacks only what the API added since", () => {
    const got = bulk("hr", "5235");
    const want = api("bill-119-hr-5235-actions.json").actions as Array<Record<string, unknown>>;
    const differing = got.actions.flatMap((a, i) => (JSON.stringify(a) === JSON.stringify(want[i]) ? [] : [i]));
    // Two committee actions gained action codes after GPO wrote the file
    assert.deepEqual(differing, [20, 21]);
    assert.deepEqual(differing.map((i) => without(got.actions[i], "actionCode")), differing.map((i) => without(want[i], "actionCode")));
  });

  it("samdt-2307: amendment detail and actions, with their recorded votes", () => {
    const a = bulk("s", "1582").amendments.find((x) => x.detail.number === "2307");
    assert.ok(a);
    const want = api("amendment-119-samdt-2307.json").amendment;
    // The XML links the record vote's .xml file where the API links its .htm page
    const links = (l: { links?: Array<{ name: string; url: string }> } | undefined) => l?.links?.map((k) => ({ ...k, url: k.url.replace(/\.(xml|htm)$/, "") }));
    assert.deepEqual(without(a.detail, "latestAction"), without(want, "latestAction"));
    assert.deepEqual(links(a.detail.latestAction), links(want.latestAction));
    assert.deepEqual(without(a.detail.latestAction!, "links"), without(want.latestAction, "links"));
    assert.deepEqual(a.actions, api("amendment-119-samdt-2307-actions.json").actions);
    const rolls = a.actions.flatMap((x) => (x.recordedVotes ?? []).map((v) => v.rollNumber));
    assert.deepEqual([...new Set(rolls)].sort(), [305, 310, 311]);
  });

  it("an amendment to an amendment names the amendment it amends", () => {
    const second = bulk("s", "1582").amendments.find((x) => x.detail.amendedAmendment);
    assert.ok(second, "the fixture keeps one amendment to SA 2307");
    const amended = second.detail.amendedAmendment!;
    assert.equal(amendmentId(amended.congress, amended.type, amended.number), "119-samdt-2307");
    assert.equal(amended.url, "https://api.congress.gov/v3/amendment/119/samdt/2307?format=json");
  });

  it("returns undefined for a file without a bill", () => {
    assert.equal(parseBillStatus("<billStatus><version>3.0.0</version></billStatus>", SOURCE), undefined);
  });
});

describe("Bill Status URLs", () => {
  it("builds the file and zip URLs GovInfo publishes", () => {
    assert.equal(billStatusFileUrl(119, "HR", 5235), "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/hr/BILLSTATUS-119hr5235.xml");
    assert.equal(billStatusZipUrl(119, "sconres"), "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/sconres/BILLSTATUS-119-sconres.zip");
    assert.deepEqual(billStatusTypes(), ["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"]);
  });
});

describe("downloadBillStatus", () => {
  let originalFetch: typeof globalThis.fetch;
  const hr = fixtureText("govinfo/BILLSTATUS-119hr5235.xml");
  beforeEach(() => {
    fetchMock.hardReset();
    originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock.fetchHandler as typeof fetch;
  });
  afterEach(() => {
    fetchMock.hardReset();
    globalThis.fetch = originalFetch;
  });

  it("converts every file in the zip and cites each file's own URL and hash", async () => {
    const zip = zipSync({ "BILLSTATUS-119hr5235.xml": strToU8(hr), "README.txt": strToU8("not a bill") });
    fetchMock.get(billStatusZipUrl(119, "hr"), { status: 200, body: zip });
    const bills = await downloadBillStatus(119, "hr");
    assert.deepEqual([...bills.keys()], ["hr5235"]);
    const record = bills.get("hr5235")!;
    assert.equal(record.source.url, billStatusFileUrl(119, "hr", 5235));
    assert.equal(record.source.sha256, sha256(hr));
    assert.equal(billId(record.detail.congress, record.detail.type, record.detail.number), "119-hr-5235");
  });

  it("retries a server error", async () => {
    const zip = zipSync({ "BILLSTATUS-119hr5235.xml": strToU8(hr) });
    let calls = 0;
    fetchMock.get(billStatusZipUrl(119, "hr"), () => (++calls === 1 ? { status: 503 } : { status: 200, body: zip }));
    const bills = await downloadBillStatus(119, "hr", { retry: { attempts: 2, sleep: async () => {} } });
    assert.equal(calls, 2);
    assert.equal(bills.size, 1);
  });
});
