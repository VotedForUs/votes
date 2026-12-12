import { test, describe, beforeEach, afterEach, before, after } from "node:test";
import assert from "node:assert";
import fetchMock from "fetch-mock";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureText } from "../test-utils/fixtures.js";
import { setupTestEnvironment, cleanupTestEnvironment, TEST_API_KEY } from "../test-setup.js";
import { AbstractCongressApi } from "./abstract-api.js";

const sandbox = createTempFs();
const R = sandbox.root;

/** Concrete subclass that exposes the protected fetch methods. */
class TestAbstractCongressApi extends AbstractCongressApi {
  protected async initializeSpecific(): Promise<void> {}

  /** Calls any protected method by name. */
  public call(name: string, ...args: unknown[]): Promise<any> {
    return (this as unknown as Record<string, (...a: unknown[]) => Promise<any>>)[name](...args);
  }
  public apiKey() {
    return this.getApiKey();
  }
  public cacheDir() {
    return this.getCacheDir();
  }
  public initialized() {
    return this.isInitialized;
  }
}

/** Every response here is a copy of a real Congress.gov response (src/fixtures). */
const real = (rel: string) => fixtureText(rel);

describe("AbstractCongressApi", () => {
  let api: TestAbstractCongressApi;

  before(() => setupTestEnvironment());
  after(() => cleanupTestEnvironment());
  beforeEach(() => {
    fetchMock.hardReset();
    sandbox.mount({});
    api = new TestAbstractCongressApi(119, fetchMock.fetchHandler as typeof fetch, `${R}/cache-${Math.random()}`);
  });
  afterEach(() => {
    fetchMock.hardReset();
    sandbox.restore();
  });

  describe("configuration", () => {
    test("defaults to the 119th Congress, the environment key and .cache/congress", () => {
      const d = new TestAbstractCongressApi();
      assert.strictEqual(d.getCongressionalTerm(), 119);
      assert.strictEqual(d.apiKey(), TEST_API_KEY);
      assert.ok(d.cacheDir().endsWith(".cache/congress"));
    });

    test("initializes once", async () => {
      assert.strictEqual(api.initialized(), false);
      await api.initialize();
      await api.initialize();
      assert.strictEqual(api.initialized(), true);
    });
  });

  describe("calls", () => {
    test("always send the key and format=json, and cache the response", async () => {
      fetchMock.get("path:/v3/congress/current", real("congress/congress-current.json"));
      await api.call("fetchCurrentCongress");
      await api.call("fetchCurrentCongress");
      const calls = fetchMock.callHistory.calls();
      assert.strictEqual(calls.length, 1);
      assert.match(calls[0].url, new RegExp(`api_key=${TEST_API_KEY}`));
      assert.match(calls[0].url, /format=json/);
    });

    test("surface HTTP errors with their status", async () => {
      fetchMock.get("path:/v3/amendment/119/samdt/1", { status: 400, body: { error: "bad" } });
      await assert.rejects(api.call("fetchAmendment", "samdt", 1), (e: { status?: number }) => e.status === 400);
    });

    test("collectSources returns each call's provenance, without the key", async () => {
      fetchMock.get("path:/v3/treaty/119/1", real("congress/treaty-119-1.json"));
      fetchMock.get("path:/v3/treaty/119/1/actions", real("congress/treaty-119-1-actions.json"));
      const { result, sources } = await api.call("collectSources", async () => {
        await api.call("fetchTreaty", 1);
        return api.call("fetchActions", "/treaty/119/1");
      });
      assert.strictEqual(result.length, 1);
      assert.deepStrictEqual(sources.map((s: { url: string }) => new URL(s.url).pathname), ["/v3/treaty/119/1", "/v3/treaty/119/1/actions"]);
      assert.ok(sources.every((s: { url: string; sha256: string }) => !s.url.includes("api_key") && s.sha256.length === 64));
    });
  });

  describe("House votes (real responses)", () => {
    test("fetchHouseVotes reads every page", async () => {
      const list = JSON.parse(real("house/house-vote-list.json"));
      fetchMock.get("path:/v3/house-vote/119/2", (call) =>
        new URL(call.url).searchParams.get("offset") === "0" ? { ...list, pagination: { count: 99, next: "more" } } : { ...list, pagination: { count: 99 } },
      );
      const votes = await api.call("fetchHouseVotes", 119, 2);
      assert.strictEqual(votes.length, list.houseRollCallVotes.length * 2);
      assert.match(fetchMock.callHistory.calls()[1].url, /offset=250/);
    });

    test("fetchHouseVotes returns nothing before a session's first vote (404)", async () => {
      fetchMock.get("path:/v3/house-vote/120/1", { status: 404, body: { error: "Not found" } });
      assert.deepStrictEqual(await api.call("fetchHouseVotes", 120, 1), []);
    });

    test("fetchHouseVoteDetails and fetchHouseVoteMembers", async () => {
      fetchMock.get("path:/v3/house-vote/119/2/123", real("house/house-vote-119-2-123.json"));
      fetchMock.get("path:/v3/house-vote/119/2/123/members", real("house/house-vote-119-2-123-members.json"));
      const item = await api.call("fetchHouseVoteDetails", 119, 2, 123);
      assert.strictEqual(item.amendmentType, "HAMDT");
      assert.strictEqual((await api.call("fetchHouseVoteMembers", 119, 2, 123)).length, 431);
      assert.match(fetchMock.callHistory.calls()[1].url, /limit=500/);
    });
  });

  describe("bills (real S. 254 responses)", () => {
    beforeEach(() => {
      fetchMock.get("path:/v3/bill/119/s/254", real("congress/bill-119-s-254.json"));
      fetchMock.get("path:/v3/bill/119/s/254/titles", real("congress/bill-119-s-254-titles.json"));
      fetchMock.get("path:/v3/bill/119/s/254/summaries", real("congress/bill-119-s-254-summaries.json"));
      fetchMock.get("path:/v3/bill/119/s/254/relatedbills", real("congress/bill-119-s-254-related.json"));
      fetchMock.get("path:/v3/bill/119/s/254/actions", real("congress/bill-119-s-254-actions.json"));
    });

    test("detail, titles, summaries, related bills and actions; types are lowercased", async () => {
      assert.strictEqual((await api.call("fetchBillInfo", "S", "254")).bill.title, "ARTIST Act");
      assert.strictEqual((await api.call("fetchBillTitles", "s", "254", { limit: 250 })).titles.length, 10);
      assert.strictEqual((await api.call("fetchBillSummaries", "s", "254")).length, 2);
      assert.ok((await api.call("fetchBillRelatedBills", "s", "254")).length > 0);
      assert.strictEqual((await api.call("fetchActions", "/bill/119/s/254")).length, 25);
    });

    test("fetchBillInfo returns undefined for missing parameters or an error", async () => {
      assert.strictEqual(await api.call("fetchBillInfo", "", ""), undefined);
      fetchMock.get("path:/v3/bill/119/hr/999999", 500);
      assert.strictEqual(await api.call("fetchBillInfo", "hr", "999999", { retry: { attempts: 1 } }), undefined);
    });
  });

  describe("members, amendments, nominations, treaties, lists (real responses)", () => {
    test("fetchMemberInfo", async () => {
      fetchMock.get("path:/v3/member/K000401", real("congress/member-K000401.json"));
      assert.strictEqual((await api.call("fetchMemberInfo", "K000401")).member.officialWebsiteUrl, "https://kiley.house.gov");
    });

    test("fetchAmendment", async () => {
      fetchMock.get("path:/v3/amendment/119/samdt/2307", real("congress/amendment-119-samdt-2307.json"));
      assert.strictEqual((await api.call("fetchAmendment", "SAMDT", "2307")).amendment.purpose, "In the nature of a substitute.");
    });

    test("fetchNomination addresses one part of a split nomination", async () => {
      fetchMock.get("path:/v3/nomination/119/1355", real("congress/nomination-119-1355.json"));
      assert.strictEqual((await api.call("fetchNomination", 1355)).nomination.citation, "PN1355");
      fetchMock.get("path:/v3/nomination/119/1272-16", { nomination: { citation: "PN1272-16" } });
      assert.strictEqual((await api.call("fetchNomination", 1272, "16")).nomination.citation, "PN1272-16");
    });

    test("fetchTreaty unwraps Congress.gov's one-entry array", async () => {
      fetchMock.get("path:/v3/treaty/119/1", real("congress/treaty-119-1.json"));
      const treaty = await api.call("fetchTreaty", 1);
      assert.strictEqual(treaty.topic, "Mutual Legal Assistance");
    });

    test("list endpoints ask for changes since a time and always refresh", async () => {
      fetchMock.get("path:/v3/treaty/119", real("congress/treaty-list-119.json"));
      await api.call("fetchAllTreaties", 119, "2026-12-01T00:00:00Z");
      const rows = await api.call("fetchAllTreaties", 119, "2026-12-01T00:00:00Z");
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(fetchMock.callHistory.calls().length, 2);
      assert.match(fetchMock.callHistory.calls()[0].url, /fromDateTime=2026-12-01T00%3A00%3A00Z/);
    });

    test("fetchCurrentCongress", async () => {
      fetchMock.get("path:/v3/congress/current", real("congress/congress-current.json"));
      assert.strictEqual((await api.call("fetchCurrentCongress")).number, 119);
    });
  });
});
