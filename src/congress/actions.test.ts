import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { fixtureJson } from "../test-utils/fixtures.js";
import { actorOf, buildTimeline, chamberOf, classifyUnrecorded, detectUnrecordedVotes, rollCallIdsOf, sameActionKey, } from "./actions.js";
import type { BillAction } from "../api-congress-gov/abstract-api.types.js";

const actions = (file: string) => fixtureJson<{ actions: BillAction[] }>(`congress/${file}`).actions;
const src = { url: "u", retrieved: "r", sha256: "s" };
const bill = (id: string) => ({ type: "bill" as const, id });

describe("classifyUnrecorded (wording copied from real 119th-Congress actions)", () => {
  const floor = (text: string, source = "Senate", extra: Partial<BillAction> = {}): BillAction => ({ text, type: "Floor", sourceSystem: { name: source }, actionDate: "2026-01-01", ...extra });

  it("counts floor decisions by voice vote or consent", () => {
    assert.deepEqual(classifyUnrecorded(floor("Passed Senate without amendment by Unanimous Consent.")), { kind: "unanimous-consent", outcome: "passed" });
    assert.deepEqual(classifyUnrecorded(floor("Passed Senate with an amendment by Unanimous Consent.")), { kind: "unanimous-consent", outcome: "passed" });
    assert.deepEqual(classifyUnrecorded(floor("Motion to proceed to consideration of measure rejected in Senate by Voice Vote.")), { kind: "voice", outcome: "rejected" });
    assert.deepEqual(classifyUnrecorded(floor("On passage Passed without objection.", "House floor actions")), { kind: "unanimous-consent", outcome: "passed" });
    assert.deepEqual(classifyUnrecorded(floor("On motion to suspend the rules and pass the bill Agreed to by voice vote.", "House floor actions")), { kind: "voice", outcome: "passed" });
    assert.deepEqual(classifyUnrecorded({ text: "Confirmed by the Senate by Voice Vote.", type: "Floor" }), { kind: "voice", outcome: "passed" });
  });

  it("ignores housekeeping, scheduling and superseded voice votes", () => {
    for (const text of [
      "Motion to reconsider laid on the table Agreed to without objection.",
      "Motion by Senator Thune to reconsider the vote by which cloture on the motion to proceed to S. 1 was not invoked agreed to in Senate by Voice Vote.",
      "The title of the measure was amended. Agreed to without objection.",
      "Senate Committee on Finance discharged by Unanimous Consent.",
      "Measure laid before Senate by unanimous consent.",
      "The previous question was ordered without objection.",
      "By unanimous consent agreement, mandatory quorum required under Rule XXII waived.",
      "POSTPONED PROCEEDINGS - At the conclusion of debate on H.R. 1, the Chair put the question on passage of the bill and by voice vote, announced that the ayes had prevailed. Mr. Smith demanded the yeas and nays and the Chair postponed further proceedings.",
    ]) {
      assert.equal(classifyUnrecorded(floor(text, "House floor actions")), null, text);
    }
  });

  it("ignores roll calls, committee actions and Library of Congress echoes", () => {
    assert.equal(classifyUnrecorded(floor("Passed Senate by Voice Vote.", "Senate", { recordedVotes: [{ chamber: "Senate", congress: 119, date: "2026-01-01", rollNumber: 1, sessionNumber: 2, url: "u" }] })), null);
    assert.equal(classifyUnrecorded(floor("Ordered to be Reported by Voice Vote.", "House committee actions", { type: "Committee" })), null);
    assert.equal(classifyUnrecorded(floor("Passed/agreed to in Senate: Passed Senate with an amendment by Unanimous Consent.", "Library of Congress")), null);
  });
});

describe("chamberOf / actorOf / keys", () => {
  it("reads the chamber from the feed, the subject, then the wording", () => {
    assert.equal(chamberOf({ text: "x", sourceSystem: { name: "House floor actions" } }, bill("119-hr-1")), "house");
    assert.equal(chamberOf({ text: "Confirmed by the Senate by Voice Vote." }, { type: "nomination", id: "119-pn-1" }), "senate");
    assert.equal(chamberOf({ text: "Passed Senate." }, bill("119-hr-1")), "senate");
    assert.equal(chamberOf({ text: "Agreed to." }, bill("119-hr-1")), null);
  });

  it("folds Library of Congress echoes onto the chamber's wording", () => {
    const chamber = { actionDate: "2026-06-03", text: "On motion to suspend the rules and pass the bill Agreed to by the Yeas and Nays: (2/3 required): 404 - 14 (Roll no. 193)." };
    const echo = { actionDate: "2026-06-03", text: "Passed/agreed to in House: On motion to suspend the rules and pass the bill Agreed to by the Yeas and Nays: (2/3 required): 404 - 14 (Roll no. 193)." };
    assert.equal(sameActionKey(chamber), sameActionKey(echo));
    assert.equal(actorOf({ ...echo, sourceSystem: { name: "Library of Congress" }, type: "Floor" }), "House");
    assert.equal(actorOf({ text: "Became Public Law No: 119-99.", type: "BecameLaw", sourceSystem: { name: "Library of Congress" } }), "President");
  });

  it("turns recordedVotes into roll-call ids", () => {
    assert.deepEqual(rollCallIdsOf({ recordedVotes: [{ chamber: "Senate", congress: 119, date: "2026-04-29", sessionNumber: 2, rollNumber: 270, url: "u" }] }, 119), ["119-s-2-270"]);
  });
});

describe("detectUnrecordedVotes + buildTimeline (real bill actions)", () => {
  it("finds the Senate consent passage of S. 254 and keeps the House roll call", () => {
    const acts = actions("bill-119-s-254-actions.json");
    const d = detectUnrecordedVotes(acts, 119, bill("119-s-254"), src);
    assert.deepEqual(d.votes.map((v) => v.id), ["119-s-20251008-s254-uc"]);
    assert.equal(d.votes[0].memberStatus, "noRecordedObjection");
    assert.equal(d.votes[0].outcome, "passed");
    const tl = buildTimeline(acts, 119, d.byAction);
    assert.deepEqual(tl.flatMap((e) => e.voteIds), ["119-s-20251008-s254-uc", "119-h-2-193"]);
    // oldest first; one entry per action, not one per report
    assert.ok(tl.every((e, i) => i === 0 || tl[i - 1].actionDate <= e.actionDate));
    assert.equal(tl.filter((e) => /Roll no\. 193/.test(e.text)).length, 1);
    assert.ok(!tl.some((e) => e.text.startsWith("Passed/agreed to")));
    assert.ok(tl.some((e) => e.text === "Became Public Law No: 119-99." && e.actor === "President"));
  });

  it("finds a House voice-vote passage among Senate roll calls (H.R. 2347)", () => {
    const acts = actions("bill-119-hr-2347-actions.json");
    const d = detectUnrecordedVotes(acts, 119, bill("119-hr-2347"), src);
    assert.deepEqual(d.votes.map((v) => [v.id, v.time]), [["119-h-20260427-hr2347-vv", "16:27:03"]]);
    const ids = buildTimeline(acts, 119, d.byAction).flatMap((e) => e.voteIds);
    assert.deepEqual(ids, ["119-h-20260427-hr2347-vv", "119-s-2-257", "119-s-2-258", "119-s-2-266", "119-s-2-268", "119-s-2-270", "119-h-2-332"]);
  });

  it("finds no unrecorded vote on a bill decided by roll calls only (H.R. 6644)", () => {
    assert.deepEqual(detectUnrecordedVotes(actions("bill-119-hr-6644-actions.json"), 119, bill("119-hr-6644"), src).votes, []);
  });

  it("finds a nomination's voice-vote confirmation, with no sourceSystem", () => {
    const d = detectUnrecordedVotes(actions("nomination-119-1355-actions.json"), 119, { type: "nomination", id: "119-pn-1355" }, src);
    assert.deepEqual(d.votes.map((v) => [v.id, v.chamber, v.actionCode]), [["119-s-20261130-pn1355-vv", "senate", "S05310"]]);
  });

  it("numbers same-day votes of one kind by time, whatever the feed order", () => {
    const a: BillAction = { actionDate: "2026-01-05", actionTime: "10:00:00", type: "Floor", sourceSystem: { name: "House floor actions" }, text: "On agreeing to the resolution Agreed to by voice vote." };
    const b: BillAction = { ...a, actionTime: "15:00:00", text: "On passage Passed by voice vote." };
    const one = detectUnrecordedVotes([b, a], 119, bill("119-hres-5"), src).votes.map((v) => [v.id, v.time]);
    const two = detectUnrecordedVotes([a, b], 119, bill("119-hres-5"), src).votes.map((v) => [v.id, v.time]);
    assert.deepEqual(one, [["119-h-20260105-hres5-vv", "10:00:00"], ["119-h-20260105-hres5-vv-2", "15:00:00"]]);
    assert.deepEqual(one, two);
  });

  it("reports vote-like actions whose chamber cannot be told", () => {
    const d = detectUnrecordedVotes([{ actionDate: "2026-01-05", type: "Floor", text: "Agreed to by voice vote." }], 119, bill("119-hr-1"), src);
    assert.equal(d.votes.length, 0);
    assert.equal(d.unattributed.length, 1);
  });
});
