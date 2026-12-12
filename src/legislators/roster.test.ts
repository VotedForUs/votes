import { describe, it, before, after, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureLegislatorsApi } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import type { RosterFile } from "./legislators.types.js";
import { RosterIndex } from "./roster.js";
import { congressDateRange, foldName, normalizeTermDate, partyCode } from "./normalize.js";

const sandbox = createTempFs();

describe("Legislators.getRoster (real congress-legislators + cvc fixtures)", () => {
  let senate: RosterFile;
  let house: RosterFile;

  before(async () => {
    setupTestEnvironment();
    sandbox.mount({});
    const api = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/cache`);
    senate = await api.getRoster("senate");
    house = await api.getRoster("house");
  });
  after(() => {
    MockYamlUtils.reset();
    MockXmlUtils.reset();
    sandbox.restore();
    cleanupTestEnvironment();
  });

  it("seats 100 senators on any sitting day, each with a LIS id", () => {
    const seated = new RosterIndex(senate).seatedOn("2026-09-29");
    assert.equal(seated.length, 100);
    assert.ok(seated.every((s) => /^S\d+$/.test(s.lis ?? "")));
  });

  it("does not seat members whose term ended on the Congress's first day", () => {
    assert.ok(senate.seats.every((s) => s.end > senate.congressStart));
  });

  it("seats every voting House member on the first day", () => {
    assert.equal(new RosterIndex(house).seatedOn("2025-01-03").length, 434);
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
    assert.equal(house.seats.find((s) => s.state === "DC")?.votingMember, false);
    const idx = new RosterIndex(house);
    assert.ok(!idx.seatedOn("2026-06-01").some((s) => s.state === "DC"));
    assert.ok(idx.seatedOn("2026-06-01", false).some((s) => s.state === "DC"));
  });

  it("ends the seat of a member who left mid-Congress", () => {
    const left = house.seats.find((s) => s.end < "2026-12-01");
    assert.ok(left, "fixture has a member who left");
    assert.equal(new RosterIndex(house).seatOn(left.bioguide, "2026-12-01"), undefined);
  });

  it("records the YAML and senate.gov sources", () => {
    assert.deepEqual(senate.sources.map((s) => new URL(s.url).pathname.split("/").pop()), ["legislators-historical.yaml", "legislators-current.yaml", "cvc_member_data.xml"]);
  });
});

describe("normalize", () => {
  it("party codes, names, Congress dates, term dates", () => {
    assert.deepEqual(["Democrat", "Republican", "ID", "Independent"].map(partyCode), ["D", "R", "I", "I"]);
    assert.throws(() => partyCode(" "));
    assert.equal(foldName("Luján, Ben Ray"), "lujan ben ray");
    assert.deepEqual(congressDateRange(120), { start: "2027-01-03", end: "2029-01-03" });
    assert.equal(normalizeTermDate("2021", true), "2021-12-31");
    assert.equal(normalizeTermDate(new Date("2025-01-03T00:00:00Z"), false), "2025-01-03");
    assert.equal(normalizeTermDate(undefined, true), "9999-12-31");
  });
});
