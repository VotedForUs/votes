import { describe, test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import fetchMock from "fetch-mock";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { mockLegislatorSources } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import { CongressApi } from "./congress-api.js";

describe("CongressApi (real responses)", () => {
  const box = createTempFs();
  const root = box.root;
  let api: CongressApi;
  const fx = (rel: string) => fs.readFileSync(new URL(`../fixtures/${rel}`, import.meta.url), "utf8");

  before(() => setupTestEnvironment());
  after(() => cleanupTestEnvironment());
  beforeEach(async () => {
    fetchMock.hardReset();
    box.mount({ [`${root}/cache`]: {} });
    MockYamlUtils.reset();
    MockXmlUtils.reset();
    mockLegislatorSources();
    api = new CongressApi(119, fetchMock.fetchHandler as typeof fetch, `${root}/cache`, MockYamlUtils as never, fs, MockXmlUtils as never);
    await api.initialize();
  });
  afterEach(() => {
    fetchMock.hardReset();
    MockYamlUtils.reset();
    MockXmlUtils.reset();
    box.restore();
  });

  test("getSenateVoteMenu and getSenateRollCall read senate.gov XML with provenance", async () => {
    MockXmlUtils.setMockData("https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml", fx("senate/vote_menu_119_2.xml"));
    MockXmlUtils.setMockData("https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00251.xml", fx("senate/vote_119_2_00251.xml"));
    const menu = await api.getSenateVoteMenu(2);
    assert.strictEqual(menu.entries.length, 5);
    const { vote, unresolvedLis } = await api.getSenateRollCall(2, 251);
    assert.deepStrictEqual(unresolvedLis, []);
    assert.strictEqual(vote.positions.Yea.length, 48);
    assert.strictEqual(vote.sources[0].url, "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00251.xml");
    assert.strictEqual(vote.sources[0].sha256.length, 64);
  });

  test("a menu that does not exist yet has no entries; an unpublished vote is unavailable", async () => {
    MockXmlUtils.setMissingAs404(true);
    assert.deepStrictEqual((await api.getSenateVoteMenu(1)).entries, []);
    MockXmlUtils.setMockData("https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00999.xml", fx("senate/vote_not_available.html"));
    await assert.rejects(api.getSenateRollCall(2, 999), (e: Error) => e.name === "XmlUnavailableError");
  });

  test("getHouseRollCall: item + members, two sources without the key", async () => {
    fetchMock.get("path:/v3/house-vote/119/2/123", fx("house/house-vote-119-2-123.json"));
    fetchMock.get("path:/v3/house-vote/119/2/123/members", fx("house/house-vote-119-2-123-members.json"));
    const { vote, recordParties } = await api.getHouseRollCall(2, 123);
    assert.strictEqual(vote.id, "119-h-2-123");
    assert.strictEqual(recordParties.A000055, "R");
    assert.deepStrictEqual(vote.sources.map((s) => new URL(s.url).pathname), ["/v3/house-vote/119/2/123", "/v3/house-vote/119/2/123/members"]);
    assert.ok(vote.sources.every((s) => !s.url.includes("api_key")));
  });

  test("getSubject(bill) fetches detail, actions, titles, summaries, related, in that source order", async () => {
    fetchMock.get("path:/v3/bill/119/s/254", fx("congress/bill-119-s-254.json"));
    fetchMock.get("path:/v3/bill/119/s/254/actions", fx("congress/bill-119-s-254-actions.json"));
    fetchMock.get("path:/v3/bill/119/s/254/titles", fx("congress/bill-119-s-254-titles.json"));
    fetchMock.get("path:/v3/bill/119/s/254/summaries", fx("congress/bill-119-s-254-summaries.json"));
    fetchMock.get("path:/v3/bill/119/s/254/relatedbills", fx("congress/bill-119-s-254-related.json"));
    const raw = await api.getSubject({ type: "bill", id: "119-s-254" });
    assert.strictEqual(raw.ref.type, "bill");
    assert.strictEqual(raw.actions.length, 25);
    assert.deepStrictEqual(raw.sources.map((s) => new URL(s.url).pathname.split("/").pop()), ["254", "actions", "titles", "summaries", "relatedbills"]);
  });

  test("getSubject(treaty) and listChangedSubjects(treaty)", async () => {
    fetchMock.get("path:/v3/treaty/119/1", fx("congress/treaty-119-1.json"));
    fetchMock.get("path:/v3/treaty/119/1/actions", fx("congress/treaty-119-1-actions.json"));
    fetchMock.get("path:/v3/treaty/119", fx("congress/treaty-list-119.json"));
    const raw = await api.getSubject({ type: "treaty", id: "119-treaty-1" });
    assert.ok(raw.ref.type === "treaty");
    assert.strictEqual((raw.detail as { topic?: string }).topic, "Mutual Legal Assistance");
    const refs = await api.listChangedSubjects("treaty", "2026-01-01T00:00:00.000Z");
    assert.deepStrictEqual(refs.map((r) => r.id).sort(), ["119-treaty-1", "119-treaty-2"]);
  });

  test("subjectEndpoint maps ids to Congress.gov paths", () => {
    assert.strictEqual(api.subjectEndpoint({ type: "bill", id: "119-hr-530" }), "/bill/119/hr/530");
    assert.strictEqual(api.subjectEndpoint({ type: "amendment", id: "119-samdt-2307" }), "/amendment/119/samdt/2307");
    assert.strictEqual(api.subjectEndpoint({ type: "nomination", id: "119-pn-1272-16" }), "/nomination/119/1272-16");
    assert.strictEqual(api.subjectEndpoint({ type: "treaty", id: "119-treaty-5-a" }), "/treaty/119/5/A");
  });
});
