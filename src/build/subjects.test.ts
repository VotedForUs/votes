import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureJson, fixtureText } from "../test-utils/fixtures.js";
import { SourceClient } from "../sources/client.js";
import {
  analyseSubject,
  buildAmendmentFile,
  buildBillFile,
  buildNominationFile,
  fetchSubject,
  listSubjects,
  nominationStatus,
  sortVoteIds,
  subjectApiPath,
  type RawSubject,
  type VoteMeta,
} from "./subjects.js";

const src = { url: "https://api.congress.gov/v3/x/actions", retrieved: "r", sha256: "s" };

const s254: RawSubject = {
  ref: { type: "bill", id: "119-s-254" },
  congress: 119,
  detail: fixtureJson<{ bill: Record<string, unknown> }>("congress/bill-119-s-254.json").bill,
  actions: fixtureJson<{ actions: [] }>("congress/bill-119-s-254-actions.json").actions,
  titles: fixtureJson<{ titles: [] }>("congress/bill-119-s-254-titles.json").titles,
  summaries: fixtureJson<{ summaries: [] }>("congress/bill-119-s-254-summaries.json").summaries,
  related: fixtureJson<{ relatedBills: [] }>("congress/bill-119-s-254-related.json").relatedBills,
  sources: [src],
};

describe("subjectApiPath", () => {
  it("maps ids to Congress.gov paths", () => {
    assert.equal(subjectApiPath({ type: "bill", id: "119-hr-530" }), "/bill/119/hr/530");
    assert.equal(subjectApiPath({ type: "amendment", id: "119-samdt-2307" }), "/amendment/119/samdt/2307");
    assert.equal(subjectApiPath({ type: "nomination", id: "119-pn-1272-16" }), "/nomination/119/1272-16");
    assert.equal(subjectApiPath({ type: "treaty", id: "119-treaty-5-a" }), "/treaty/119/5/A");
  });
});

describe("buildBillFile (real S. 254 responses)", () => {
  const { detection, timeline } = analyseSubject(s254);
  const meta = new Map<string, VoteMeta>([
    ["119-s-20251008-s254-uc", { chamber: "senate", when: "2025-10-08" }],
    ["119-h-2-193", { chamber: "house", when: "2026-06-03T14:17:39" }],
  ]);
  const voteIds = sortVoteIds([...timeline.flatMap((e) => e.voteIds)], meta);
  const file = buildBillFile(s254, timeline, voteIds, meta);

  it("carries the bill's facts", () => {
    assert.equal(file.title, "ARTIST Act");
    assert.equal(file.type, "s");
    assert.equal(file.number, 254);
    assert.equal(file.originChamber, "senate");
    assert.equal(file.sponsor, "S001198");
    assert.deepEqual(file.laws, [{ type: "Public Law", number: "119-99" }]);
    assert.equal(file.status, "becameLaw");
    assert.equal(file.titles.length, 10);
  });

  it("keeps CRS summaries oldest first and related bills by id", () => {
    assert.deepEqual(file.crsSummaries.map((s) => s.versionCode), ["00", "49"]);
    assert.ok(file.relatedBills.some((r) => r.id === "119-hr-5694" && r.relationships.some((x) => x.type === "Identical bill")));
  });

  it("orders votes and names the final vote in each chamber", () => {
    assert.equal(detection.votes.length, 1);
    assert.deepEqual(file.voteIds, ["119-s-20251008-s254-uc", "119-h-2-193"]);
    assert.deepEqual(file.finalVotes, { senate: "119-s-20251008-s254-uc", house: "119-h-2-193" });
  });
});

describe("buildAmendmentFile (real S.Amdt. 2307)", () => {
  it("names what it amends and its roll calls", () => {
    const raw: RawSubject = {
      ref: { type: "amendment", id: "119-samdt-2307" },
      congress: 119,
      detail: fixtureJson<{ amendment: Record<string, unknown> }>("congress/amendment-119-samdt-2307.json").amendment,
      actions: fixtureJson<{ actions: [] }>("congress/amendment-119-samdt-2307-actions.json").actions,
      sources: [src],
    };
    const { timeline, detection } = analyseSubject(raw);
    const file = buildAmendmentFile(raw, timeline, timeline.flatMap((e) => e.voteIds));
    assert.equal(file.chamber, "senate");
    assert.equal(file.sponsor, "H000601");
    assert.equal(file.purpose, "In the nature of a substitute.");
    assert.deepEqual(file.amends, { type: "bill", id: "119-s-1582" });
    assert.ok(file.voteIds.includes("119-s-1-311"));
    assert.equal(detection.votes.length, 0);
  });
});

describe("buildNominationFile (real PN1355)", () => {
  it("builds a voice-vote confirmation", () => {
    const raw: RawSubject = {
      ref: { type: "nomination", id: "119-pn-1355" },
      congress: 119,
      detail: fixtureJson<{ nomination: Record<string, unknown> }>("congress/nomination-119-1355.json").nomination,
      actions: fixtureJson<{ actions: [] }>("congress/nomination-119-1355-actions.json").actions,
      sources: [src],
    };
    const { timeline, detection } = analyseSubject(raw);
    const file = buildNominationFile(raw, timeline, detection.votes.map((v) => v.id));
    assert.equal(file.citation, "PN1355");
    assert.equal(file.organization, "Coast Guard");
    assert.equal(file.isCivilian, false); // a Coast Guard officer: nominationType.isMilitary
    assert.deepEqual(file.voteIds, ["119-s-20261130-pn1355-vv"]);
    assert.equal(file.part, undefined);
  });

  it("reads status from the latest action", () => {
    assert.equal(nominationStatus("Confirmed by the Senate by Yea-Nay Vote. 51 - 47."), "confirmed");
    assert.equal(nominationStatus("Received message of withdrawal of nomination from the President."), "withdrawn");
    assert.equal(nominationStatus("Returned to the President under the provisions of Senate Rule XXXI."), "returned");
    assert.equal(nominationStatus("Placed on Senate Executive Calendar."), "pending");
  });
});

describe("Congress.gov lists and fetches", () => {
  const sandbox = createTempFs();
  const R = sandbox.root;
  beforeEach(() => sandbox.mount({ [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  const clientFor = (routes: Record<string, string>, seen: string[] = []) =>
    new SourceClient({
      cacheDir: `${R}/cache`,
      congressApiKey: "k",
      sleep: async () => {},
      fetch: (async (url: string | URL) => {
        seen.push(String(url));
        const body = routes[new URL(String(url)).pathname];
        return body ? new Response(body, { status: 200 }) : new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch,
    });

  it("lists treaties with their ids (real list)", async () => {
    const rows = await listSubjects(clientFor({ "/v3/treaty/119": fixtureText("congress/treaty-list-119.json") }), 119, "treaty");
    assert.deepEqual(rows.map((r) => r.ref.id).sort(), ["119-treaty-1", "119-treaty-2"]);
  });

  it("asks for changes since the last run", async () => {
    const seen: string[] = [];
    await listSubjects(clientFor({}, seen), 119, "bill", "2026-12-05T04:00:00.000Z");
    assert.match(seen[0], /fromDateTime=2026-12-05T04%3A00%3A00Z/);
  });

  it("fetches a bill's five parts", async () => {
    const raw = await fetchSubject(
      clientFor({
        "/v3/bill/119/s/254": fixtureText("congress/bill-119-s-254.json"),
        "/v3/bill/119/s/254/actions": fixtureText("congress/bill-119-s-254-actions.json"),
        "/v3/bill/119/s/254/titles": fixtureText("congress/bill-119-s-254-titles.json"),
        "/v3/bill/119/s/254/summaries": fixtureText("congress/bill-119-s-254-summaries.json"),
        "/v3/bill/119/s/254/relatedbills": fixtureText("congress/bill-119-s-254-related.json"),
      }),
      { type: "bill", id: "119-s-254" },
    );
    assert.equal(raw.detail.title, "ARTIST Act");
    assert.equal(raw.actions.length, 25);
    assert.equal(raw.sources.length, 5);
  });
});
