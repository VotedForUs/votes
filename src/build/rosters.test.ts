import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { fixtureLegislators, fixtureSenateMembers } from "../test-utils/fixtures.js";
import { buildRoster, RosterIndex, toArray } from "./rosters.js";

const legislators = fixtureLegislators();

describe("buildRoster (real congress-legislators + cvc fixtures)", () => {
  const senate = buildRoster(119, "senate", legislators, fixtureSenateMembers(), []);
  const house = buildRoster(119, "house", legislators, undefined, []);

  it("seats 100 senators on any sitting day, each with a LIS id", () => {
    const idx = new RosterIndex(senate);
    const seated = idx.seatedOn("2026-09-29");
    assert.equal(seated.length, 100);
    assert.ok(seated.every((s) => /^S\d+$/.test(s.lis ?? "")));
  });

  it("does not seat members whose term ended on the Congress's first day", () => {
    assert.ok(senate.seats.every((s) => s.end > senate.congressStart));
  });

  it("splits a seat at a party switch (Kiley, R → I on 2026-03-09)", () => {
    const kiley = house.seats.filter((s) => s.bioguide === "K000401");
    assert.deepEqual(kiley.map((s) => [s.party, s.start, s.end]), [
      ["R", "2025-01-03", "2026-03-08"],
      ["I", "2026-03-09", "2027-01-03"],
    ]);
    const idx = new RosterIndex(house);
    assert.equal(idx.seatOn("K000401", "2026-03-08")?.party, "R");
    assert.equal(idx.seatOn("K000401", "2026-03-09T10:00:00-05:00")?.party, "I");
  });

  it("marks delegates as non-voting and leaves them out by default", () => {
    const dc = house.seats.find((s) => s.state === "DC");
    assert.equal(dc?.votingMember, false);
    const idx = new RosterIndex(house);
    assert.ok(!idx.seatedOn("2026-06-01").some((s) => s.state === "DC"));
    assert.ok(idx.seatedOn("2026-06-01", false).some((s) => s.state === "DC"));
  });

  it("ends the seat of a member who left mid-Congress", () => {
    const idx = new RosterIndex(house);
    const left = house.seats.find((s) => s.end < "2026-12-01");
    assert.ok(left, "fixture has a member who left");
    assert.equal(idx.seatOn(left.bioguide, "2026-12-01"), undefined);
  });

  it("maps LIS ids to bioguide ids", () => {
    const idx = new RosterIndex(senate);
    const any = senate.seats[0];
    assert.equal(idx.bioguideForLis(any.lis!), any.bioguide);
    assert.equal(idx.bioguideForLis("S000"), undefined);
  });
});

describe("toArray", () => {
  it("normalises XML singletons", () => {
    assert.deepEqual(toArray(undefined), []);
    assert.deepEqual(toArray(1), [1]);
    assert.deepEqual(toArray([1, 2]), [1, 2]);
  });
});
