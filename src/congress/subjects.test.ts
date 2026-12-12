import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { fixtureJson } from "../test-utils/fixtures.js";
import type {
  AmendmentResponse,
  BillActionsResponse,
  BillRelatedBillsResponse,
  BillResponse,
  BillSummariesResponse,
  BillTitlesResponse,
  NominationResponse,
  TreatyResponse,
} from "../api-congress-gov/abstract-api.types.js";
import { buildTimeline, detectUnrecordedVotes } from "./actions.js";
import { buildSubjectFile, nominationStatus, sortVoteIds, type RawSubject, type VoteMeta } from "./subjects.js";
import type { AmendmentFile, BillFile, NominationFile, TreatyFile } from "./congress-api.types.js";

const src = { url: "https://api.congress.gov/v3/x/actions", retrieved: "r", sha256: "s" };
const actions = (rel: string) => fixtureJson<BillActionsResponse>(rel).actions;
const analyse = (raw: RawSubject) => {
  const detection = detectUnrecordedVotes(raw.actions, raw.congress, raw.ref, src);
  return { detection, timeline: buildTimeline(raw.actions, raw.congress, detection.byAction) };
};

describe("bill file (real S. 254 responses)", () => {
  const raw: RawSubject = {
    ref: { type: "bill", id: "119-s-254" },
    congress: 119,
    detail: fixtureJson<BillResponse>("congress/bill-119-s-254.json").bill,
    actions: actions("congress/bill-119-s-254-actions.json"),
    titles: fixtureJson<BillTitlesResponse>("congress/bill-119-s-254-titles.json").titles,
    summaries: fixtureJson<BillSummariesResponse>("congress/bill-119-s-254-summaries.json").summaries,
    related: fixtureJson<BillRelatedBillsResponse>("congress/bill-119-s-254-related.json").relatedBills,
    sources: [src],
  };
  const { detection, timeline } = analyse(raw);
  const meta = new Map<string, VoteMeta>([
    ["119-s-20251008-s254-uc", { chamber: "senate", when: "2025-10-08" }],
    ["119-h-2-193", { chamber: "house", when: "2026-06-03T14:17:39" }],
  ]);
  const file = buildSubjectFile(raw, timeline, sortVoteIds(timeline.flatMap((e) => e.voteIds), meta), meta) as BillFile;

  it("carries the bill's facts", () => {
    assert.equal(file.title, "ARTIST Act");
    assert.deepEqual([file.type, file.number, file.originChamber, file.sponsor], ["s", 254, "senate", "S001198"]);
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

describe("amendment, nomination and treaty files (real responses)", () => {
  it("amendment: what it amends and its roll calls", () => {
    const raw: RawSubject = {
      ref: { type: "amendment", id: "119-samdt-2307" },
      congress: 119,
      detail: fixtureJson<AmendmentResponse>("congress/amendment-119-samdt-2307.json").amendment,
      actions: actions("congress/amendment-119-samdt-2307-actions.json"),
      sources: [src],
    };
    const { timeline, detection } = analyse(raw);
    const file = buildSubjectFile(raw, timeline, timeline.flatMap((e) => e.voteIds), new Map()) as AmendmentFile;
    assert.deepEqual([file.chamber, file.sponsor, file.purpose], ["senate", "H000601", "In the nature of a substitute."]);
    assert.deepEqual(file.amends, { type: "bill", id: "119-s-1582" });
    assert.ok(file.voteIds.includes("119-s-1-311"));
    assert.equal(detection.votes.length, 0);
  });

  it("nomination: a voice-vote confirmation", () => {
    const raw: RawSubject = {
      ref: { type: "nomination", id: "119-pn-1355" },
      congress: 119,
      detail: fixtureJson<NominationResponse>("congress/nomination-119-1355.json").nomination,
      actions: actions("congress/nomination-119-1355-actions.json"),
      sources: [src],
    };
    const { timeline, detection } = analyse(raw);
    const file = buildSubjectFile(raw, timeline, detection.votes.map((v) => v.id), new Map()) as NominationFile;
    assert.deepEqual([file.citation, file.organization, file.isCivilian, file.part], ["PN1355", "Coast Guard", false, undefined]);
    assert.deepEqual(file.voteIds, ["119-s-20261130-pn1355-vv"]);
    assert.equal(file.status, "confirmed");
  });

  it("treaty: titles and topic, no vote-like referral", () => {
    const raw: RawSubject = {
      ref: { type: "treaty", id: "119-treaty-1" },
      congress: 119,
      detail: fixtureJson<TreatyResponse>("congress/treaty-119-1.json").treaty[0],
      actions: actions("congress/treaty-119-1-actions.json"),
      sources: [src],
    };
    const { timeline, detection } = analyse(raw);
    const file = buildSubjectFile(raw, timeline, [], new Map()) as TreatyFile;
    assert.equal(file.topic, "Mutual Legal Assistance");
    assert.equal(file.titles[1].titleType, "Treaty - Short Title");
    assert.equal(file.transmittedDate, "2025-01-14");
    assert.equal(detection.votes.length, 0);
    assert.equal(timeline.length, 1);
  });

  it("nomination status from the latest action", () => {
    assert.equal(nominationStatus("Confirmed by the Senate by Yea-Nay Vote. 51 - 47."), "confirmed");
    assert.equal(nominationStatus("Received message of withdrawal of nomination from the President."), "withdrawn");
    assert.equal(nominationStatus("Returned to the President under the provisions of Senate Rule XXXI."), "returned");
    assert.equal(nominationStatus("Placed on Senate Executive Calendar."), "pending");
  });
});
