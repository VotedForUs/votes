import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import fetchMock from "fetch-mock";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureJson, fixtureLegislators, fixtureLegislatorsApi, fixtureText } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import type { MemberResponse } from "../api-congress-gov/abstract-api.types.js";
import { buildLegislatorFile, partyHistoryOf } from "./legislator-file.js";

const legislators = fixtureLegislators();
const kiley = legislators.find((l) => l.id.bioguide === "K000401")!;
const member = fixtureJson<MemberResponse>("congress/member-K000401.json").member;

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

describe("Legislators.getLegislatorFile", () => {
  const sandbox = createTempFs();
  const R = sandbox.root;
  before(() => setupTestEnvironment());
  after(() => cleanupTestEnvironment());
  beforeEach(() => {
    fetchMock.hardReset();
    sandbox.mount({ [`${R}/out`]: {} });
  });
  afterEach(() => {
    fetchMock.hardReset();
    MockYamlUtils.reset();
    MockXmlUtils.reset();
    sandbox.restore();
  });

  it("fetches /member through the API layer, downloads the portrait, gives every senator a LIS id", async () => {
    fetchMock.get("path:/v3/member/K000401", fixtureText("congress/member-K000401.json"));
    fetchMock.get("https://www.congress.gov/img/member/k000401_200.jpg", "JPEG");
    const api = await fixtureLegislatorsApi(fetchMock.fetchHandler as typeof fetch, `${R}/cache`);
    const file = await api.getLegislatorFile("K000401", { today: "2026-12-06", legislatorsDir: `${R}/out` });
    assert.equal(file?.portrait.file, "portraits/K000401.jpg");
    assert.equal(fs.readFileSync(`${R}/out/portraits/K000401.jpg`, "utf8"), "JPEG");
    assert.ok(file?.sources.some((s) => s.url.includes("/v3/member/K000401") && !s.url.includes("api_key")));
    assert.ok(file?.sources.some((s) => s.url.endsWith("legislators-current.yaml")));

    for (const leg of legislators.filter((l) => l.terms.at(-1)?.type === "sen" && l.terms.at(-1)!.end > "2026-12-06")) {
      assert.match(api.lisMemberIdFromBioguideId(leg.id.bioguide) ?? "", /^S\d+$/, leg.id.bioguide);
    }
  });

  it("builds a file without Congress.gov data when /member answers 404", async () => {
    fetchMock.get("path:/v3/member/K000401", 404);
    const api = await fixtureLegislatorsApi(fetchMock.fetchHandler as typeof fetch, `${R}/cache`);
    const file = await api.getLegislatorFile("K000401", { today: "2026-12-06" });
    assert.equal(file?.portrait.file, null);
    assert.equal(file?.displayName, "Kevin Kiley");
  });
});
