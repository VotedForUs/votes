import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { castCategory, congressDateRange, foldName, outcomeOf, partyCode, senateDateToIso } from "./normalize.js";

describe("castCategory", () => {
  it("maps every official cast", () => {
    for (const c of ["Yea", "Aye", "Guilty"]) assert.equal(castCategory(c), "affirmative");
    for (const c of ["Nay", "No", "Not Guilty"]) assert.equal(castCategory(c), "negative");
    assert.equal(castCategory("Present"), "present");
    assert.equal(castCategory("Present, Giving Live Pair"), "present");
    assert.equal(castCategory("Not Voting"), "notVoting");
    assert.equal(castCategory("Maybe"), null);
  });
});

describe("partyCode", () => {
  it("accepts names and codes", () => {
    assert.equal(partyCode("Democrat"), "D");
    assert.equal(partyCode("Republican"), "R");
    assert.equal(partyCode("ID"), "I");
    assert.equal(partyCode("Independent"), "I");
    assert.throws(() => partyCode(" "));
  });
});

describe("outcomeOf", () => {
  it("classifies every result seen in the 119th Congress", () => {
    for (const r of ["Agreed to", "Passed", "Confirmed", "Sustained", "Well Taken", "Cloture Motion Agreed to", "Bill Passed"]) {
      assert.equal(outcomeOf(r), "passed", r);
    }
    for (const r of ["Rejected", "Failed", "Not Sustained", "Motion to Proceed Rejected", "Decision of Chair Not Sustained", "Joint Resolution Defeated"]) {
      assert.equal(outcomeOf(r), "rejected", r);
    }
  });

  it("reads veto overrides and impeachment verdicts by their question", () => {
    assert.equal(outcomeOf("Veto Sustained"), "rejected");
    assert.equal(outcomeOf("Veto Overridden"), "passed");
    assert.equal(outcomeOf("Guilty"), "passed");
    assert.equal(outcomeOf("Not Guilty"), "rejected");
  });

  it("refuses to guess", () => {
    assert.throws(() => outcomeOf("Held at the desk"));
  });
});

describe("senateDateToIso", () => {
  it("adds the Eastern offset for the date", () => {
    assert.equal(senateDateToIso("September 29, 2026,  02:21 PM"), "2026-09-29T14:21:00-04:00");
    assert.equal(senateDateToIso("January 9, 2025, 12:05 AM"), "2025-01-09T00:05:00-05:00");
    assert.throws(() => senateDateToIso("29-Sep"));
  });
});

describe("congressDateRange / foldName", () => {
  it("computes the Congress range", () => {
    assert.deepEqual(congressDateRange(119), { start: "2025-01-03", end: "2027-01-03" });
    assert.deepEqual(congressDateRange(120), { start: "2027-01-03", end: "2029-01-03" });
  });
  it("folds names", () => {
    assert.equal(foldName("Luján, Ben Ray"), "lujan ben ray");
  });
});
