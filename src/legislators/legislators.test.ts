import { describe, it, before, after, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureLegislatorsApi, fixtureText, mockLegislatorSources } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import { Legislators, SENATE_MEMBERS_URL } from "./legislators.js";

const sandbox = createTempFs();

describe("Legislators (real congress-legislators and senate.gov files)", () => {
  before(() => {
    setupTestEnvironment();
    sandbox.mount({});
  });
  after(() => {
    sandbox.restore();
    cleanupTestEnvironment();
  });
  afterEach(() => {
    MockYamlUtils.reset();
    MockXmlUtils.reset();
  });

  it("maps every current senator's LIS id, from senate.gov", async () => {
    const api = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/c1`);
    const cvc = fixtureText("senate/cvc_member_data.xml");
    const pairs = [...cvc.matchAll(/<senator lis_member_id="(S\d+)">[\s\S]*?<bioguideId>(\w+)<\/bioguideId>/g)];
    assert.equal(pairs.length, 100);
    for (const [, lis, bioguide] of pairs) {
      assert.equal(api.bioguideIdFromLisMemberId(lis), bioguide, lis);
      assert.equal(api.lisMemberIdFromBioguideId(bioguide), lis, bioguide);
    }
    assert.equal(api.bioguideIdFromLisMemberId("S999"), undefined);
  });

  it("maps a former senator's LIS id from the historical YAML (S440, not on senate.gov any more)", async () => {
    const api = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/c2`);
    assert.equal(api.bioguideIdFromLisMemberId("S440"), "A000383");
  });

  it("reads a Senate member file with a single <senator> (an object, not an array)", async () => {
    const cvc = fixtureText("senate/cvc_member_data.xml");
    const first = cvc.match(/<senator [\s\S]*?<\/senator>/)![0];
    const lis = first.match(/lis_member_id="(S\d+)"/)![1];
    const one = cvc.replace(/<senator [\s\S]*<\/senator>/, first);
    mockLegislatorSources();
    MockXmlUtils.setMockData(SENATE_MEMBERS_URL, one);
    const api = new Legislators(119, globalThis.fetch, `${sandbox.root}/c3`, MockYamlUtils as never, undefined, MockXmlUtils as never);
    await api.initialize();
    assert.ok(api.bioguideIdFromLisMemberId(lis));
  });

  it("records the provenance of every source file", async () => {
    const api = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/c4`);
    assert.deepEqual(
      api.getLegislatorSources().map((s) => s.url.split("/").pop()),
      ["legislators-historical.yaml", "legislators-current.yaml", "legislators-social-media.yaml", "cvc_member_data.xml"],
    );
    assert.ok(api.getLegislatorSources().every((s) => s.sha256.length === 64));
  });

  it("puts official social accounts in the legislator file, without the numeric ids", async () => {
    mockLegislatorSources();
    const api = new Legislators(119, (async () => new Response("", { status: 404 })) as typeof fetch, `${sandbox.root}/c5`, MockYamlUtils as never, undefined, MockXmlUtils as never);
    await api.initialize();
    const file = await api.getLegislatorFile("K000401", { today: "2026-12-06" });
    assert.deepEqual(file?.social, { twitter: "RepKiley", facebook: "100089382125341", youtube: "repkevinkiley" });
    assert.ok(file?.sources.some((s) => s.url.endsWith("legislators-social-media.yaml")));
  });

  it("fails initialisation when a source cannot be downloaded", async () => {
    MockYamlUtils.setShouldThrowError(true, "Network error");
    const api = new Legislators(119, globalThis.fetch, `${sandbox.root}/c6`, MockYamlUtils as never, undefined, MockXmlUtils as never);
    await assert.rejects(() => api.initialize(), /Network error/);
  });
});
