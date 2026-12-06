import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureJson, fixtureLegislators, fixtureText } from "../test-utils/fixtures.js";
import { SourceClient } from "../sources/client.js";
import { buildLegislatorFile, fetchMember, partyHistoryOf, type RawMember } from "./legislators.js";

const legislators = fixtureLegislators();
const kiley = legislators.find((l) => l.id.bioguide === "K000401")!;
const member = fixtureJson<{ member: RawMember }>("congress/member-K000401.json").member;

describe("buildLegislatorFile (real YAML + Congress.gov member)", () => {
  const file = buildLegislatorFile(kiley, member, { today: "2026-12-06", portraitFile: "portraits/K000401.jpg", sources: [] });

  it("takes names and seat from the YAML", () => {
    assert.equal(file.displayName, "Kevin Kiley");
    assert.equal(file.sortName, "kiley kevin patrick");
    assert.equal(file.chamber, "house");
    assert.equal(file.state, "CA");
    assert.equal(file.district, 3);
  });

  it("keeps the party switch Congress.gov does not show", () => {
    assert.equal(file.party, "I");
    assert.deepEqual(file.partyHistory.slice(-2), [
      { party: "R", start: "2023-01-03", end: "2026-03-08" },
      { party: "I", start: "2026-03-09" },
    ]);
  });

  it("takes portrait, website and current status from Congress.gov", () => {
    assert.deepEqual(file.portrait, { file: "portraits/K000401.jpg", sourceUrl: "https://www.congress.gov/img/member/k000401_200.jpg", attribution: "Image courtesy of the Member" });
    assert.equal(file.officialWebsiteUrl, "https://kiley.house.gov");
    assert.equal(file.current, true);
    assert.equal(file.ids?.govtrack, 456881);
  });

  it("gives every senator in the fixture a LIS id", () => {
    for (const leg of legislators.filter((l) => l.terms.at(-1)?.type === "sen" && l.terms.at(-1)!.end > "2026-12-06")) {
      assert.match(buildLegislatorFile(leg, undefined, { today: "2026-12-06", sources: [] }).lis ?? "", /^S\d+$/, leg.id.bioguide);
    }
  });
});

describe("partyHistoryOf", () => {
  it("merges consecutive terms with one party", () => {
    const terms = [
      { type: "rep", start: "2019-01-03", end: "2021-01-03", state: "X", party: "Democrat" },
      { type: "rep", start: "2021-01-03", end: "2023-01-03", state: "X", party: "Democrat" },
      { type: "sen", start: "2023-01-03", end: "2029-01-03", state: "X", party: "Independent" },
    ];
    assert.deepEqual(partyHistoryOf(terms, "2026-01-01"), [
      { party: "D", start: "2019-01-03", end: "2023-01-03" },
      { party: "I", start: "2023-01-03" },
    ]);
  });
});

describe("fetchMember", () => {
  const sandbox = createTempFs();
  const R = sandbox.root;
  beforeEach(() => sandbox.mount({ [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  it("fetches the record and downloads the portrait", async () => {
    const client = new SourceClient({
      cacheDir: `${R}/cache`,
      congressApiKey: "k",
      fetch: (async (url: string | URL) =>
        String(url).includes("/member/K000401") ? new Response(fixtureText("congress/member-K000401.json")) : new Response("JPEG")) as typeof fetch,
    });
    const res = await fetchMember(client, "K000401", `${R}/out/portraits/K000401.jpg`);
    assert.equal(res.portrait, true);
    assert.equal(res.member?.officialWebsiteUrl, "https://kiley.house.gov");
    assert.equal(fs.readFileSync(`${R}/out/portraits/K000401.jpg`, "utf8"), "JPEG");
  });
});
