import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { fixtureText } from "../test-utils/fixtures.js";
import { parseBillStatus, type BillStatusRecord } from "../govinfo/bill-status.js";
import { chooseBillSources, loadBillBaseline } from "./bill-baseline.js";

const SOURCE = { url: "https://www.govinfo.gov/bulkdata/BILLSTATUS/119/s/BILLSTATUS-119s1582.xml", retrieved: "2026-12-14T00:00:00.000Z", sha256: "0" };

describe("chooseBillSources", () => {
  const bulk = new Map<string, string | undefined>([
    ["119-hr-1", "2026-10-02T10:56:44Z"],
    ["119-hr-2", "2026-10-02T10:56:44Z"],
    ["119-hr-3", "2026-12-13T09:00:00Z"],
    ["119-hr-4", "2026-12-10T09:00:00Z"],
    ["119-s-2339", "2026-10-07T11:35:02Z"],
  ]);

  it("takes a bulk record whose day Congress.gov's list does not pass, and sends the rest to the API with a reason", () => {
    const choice = chooseBillSources(
      [
        { id: "119-hr-1", updateDate: "2026-10-02" }, // same old day: current
        { id: "119-hr-2", updateDate: "2026-09-30" }, // list older than bulk (bulk caught a later change): current
        { id: "119-hr-3", updateDate: "2026-12-13" }, // same day, recent: may have changed after GPO wrote the file
        { id: "119-hr-4", updateDate: "2026-12-10" }, // same day, outside the recent window: current
        { id: "119-s-2339", updateDate: "2026-12-12" }, // a stalled bulk file
        { id: "119-hr-9", updateDate: "2026-12-13" }, // not in bulk yet
      ],
      bulk,
      "2026-12-14",
    );
    assert.deepEqual([...choice.fromBulk].sort(), ["119-hr-1", "119-hr-2", "119-hr-4"]);
    assert.deepEqual(Object.fromEntries(choice.fromApi), { "119-hr-3": "recent", "119-s-2339": "behind", "119-hr-9": "missing" });
  });

  it("sends a bill to the API when the list gives no date", () => {
    assert.deepEqual(Object.fromEntries(chooseBillSources([{ id: "119-hr-1" }], bulk, "2026-12-14").fromApi), { "119-hr-1": "behind" });
  });

  it("widens or narrows the recent window", () => {
    const listed = [{ id: "119-hr-4", updateDate: "2026-12-10" }];
    assert.equal(chooseBillSources(listed, bulk, "2026-12-14", 4).fromApi.get("119-hr-4"), "recent");
    assert.ok(chooseBillSources(listed, bulk, "2026-12-14", 0).fromBulk.has("119-hr-4"));
  });
});

describe("loadBillBaseline", () => {
  const s1582 = parseBillStatus(fixtureText("govinfo/BILLSTATUS-119s1582.xml"), SOURCE)!;
  const download = async (_congress: number, type: string): Promise<Map<string, BillStatusRecord>> => (type === "s" ? new Map([["s1582", s1582]]) : new Map());

  it("keeps the current bills and the amendments quiet since the given day, each citing the bill's file", async () => {
    const messages: string[] = [];
    const listed = [{ id: "119-s-1582", updateDate: "2026-07-29" }, { id: "119-hr-9", updateDate: "2026-12-13" }];
    const baseline = await loadBillBaseline(119, listed, { today: "2026-12-14", quietSince: "2026-11-30", download, log: (m) => messages.push(m) });
    assert.deepEqual([...baseline.bills.keys()], ["119-s-1582"]);
    assert.ok(baseline.amendments.has("119-samdt-2307"));
    assert.equal(baseline.amendments.get("119-samdt-2307")!.source.url, SOURCE.url);
    assert.equal(baseline.choice.fromApi.get("119-hr-9"), "missing");
    assert.match(messages[0], /1 files; 1 bills from bulk, 1 from Congress\.gov \(1 not in bulk, 0 newer on Congress\.gov, 0 updated in the last days\)/);
  });

  it("leaves out amendments with recent actions, and every amendment of a bill taken from the API", async () => {
    const recent = await loadBillBaseline(119, [{ id: "119-s-1582", updateDate: "2026-07-29" }], { today: "2026-12-14", quietSince: "2025-06-01", download });
    assert.equal(recent.amendments.has("119-samdt-2307"), false, "SA 2307's last action (2025-06-12) is after the quiet day");
    const behind = await loadBillBaseline(119, [{ id: "119-s-1582", updateDate: "2026-12-12" }], { today: "2026-12-14", quietSince: "2026-11-30", download });
    assert.equal(behind.bills.size, 0);
    assert.equal(behind.amendments.size, 0);
  });
});
