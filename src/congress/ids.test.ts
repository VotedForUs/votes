import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  amendmentId,
  billId,
  nominationId,
  parseVoteId,
  rollCallVoteId,
  subjectFromCitation,
  subjectFromSenateDocument,
  subjectToken,
  treatyId,
  unrecordedVoteId,
  subjectTypeOfId,
} from "./ids.js";

describe("vote ids", () => {
  it("formats roll-call ids per chamber and session", () => {
    assert.equal(rollCallVoteId(119, "senate", 2, 251), "119-s-2-251");
    assert.equal(rollCallVoteId(119, "house", 1, 7), "119-h-1-7");
  });

  it("formats unrecorded ids from the action date and subject", () => {
    assert.equal(unrecordedVoteId(119, "senate", "2026-07-30", "119-sjres-140", "voice"), "119-s-20260730-sjres140-vv");
    assert.equal(unrecordedVoteId(119, "house", "2025-02-03", "119-pn-1272-16", "unanimous-consent", 2), "119-h-20250203-pn1272-16-uc-2");
    assert.throws(() => unrecordedVoteId(119, "house", "2025-2-3", "119-hr-1", "voice"));
  });

  it("round-trips through parseVoteId", () => {
    assert.deepEqual(parseVoteId("119-s-2-251"), { kind: "roll-call", congress: 119, chamber: "senate", session: 2, rollNumber: 251 });
    assert.deepEqual(parseVoteId("119-h-20250203-pn1272-16-uc-2"), {
      kind: "unanimous-consent", congress: 119, chamber: "house", date: "2025-02-03", subjectToken: "pn1272-16", ordinal: 2,
    });
    assert.deepEqual(parseVoteId("119-s-20260730-sjres140-vv"), {
      kind: "voice", congress: 119, chamber: "senate", date: "2026-07-30", subjectToken: "sjres140", ordinal: 1,
    });
    assert.equal(parseVoteId("119-HR-1-3"), null);
  });

  it("derives subject tokens", () => {
    assert.equal(subjectToken("119-sjres-140"), "sjres140");
    assert.equal(subjectToken("119-treaty-5-a"), "treaty5-a");
    assert.throws(() => subjectToken("hr-1"));
  });
});

describe("subject ids", () => {
  it("lowercases bill and amendment types", () => {
    assert.equal(billId(119, "HJRES", "12"), "119-hjres-12");
    assert.equal(amendmentId(119, "SAMDT", 2307), "119-samdt-2307");
    assert.equal(amendmentId(119, "HAMDT", "175"), "119-hamdt-175");
  });

  it("keeps nomination parts and treaty suffixes", () => {
    assert.equal(nominationId(119, 1272, "16"), "119-pn-1272-16");
    assert.equal(nominationId(119, 373), "119-pn-373");
    assert.match(treatyId(119, 5, "A"), /^119-treaty-5-a$/);
  });

  it("reads senate.gov document fields (values copied from real vote XML)", () => {
    assert.deepEqual(subjectFromSenateDocument(119, "S.J.Res.", "197"), { type: "bill", id: "119-sjres-197" });
    assert.deepEqual(subjectFromSenateDocument(119, "PN", "25-28"), { type: "nomination", id: "119-pn-25-28" });
    assert.deepEqual(subjectFromSenateDocument(119, "PN", "373"), { type: "nomination", id: "119-pn-373" });
    assert.equal(subjectFromSenateDocument(119, "", ""), null);
    assert.throws(() => subjectFromSenateDocument(119, "Q.Z.", "1"));
  });

  it("reads citations", () => {
    assert.deepEqual(subjectFromCitation(119, "S.Amdt. 2307"), { type: "amendment", id: "119-samdt-2307" });
    assert.deepEqual(subjectFromCitation(119, "S. 1582"), { type: "bill", id: "119-s-1582" });
    assert.equal(subjectFromCitation(119, " "), null);
  });
});

describe("subjectTypeOfId", () => {
  it("reads the type from the id", () => {
    assert.deepEqual(["119-hr-1", "119-samdt-2307", "119-pn-1272-16", "119-treaty-5"].map(subjectTypeOfId), ["bill", "amendment", "nomination", "treaty"]);
  });
});
