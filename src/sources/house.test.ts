import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureJson, fixtureText } from "../test-utils/fixtures.js";
import { SourceClient } from "./client.js";
import {
  buildHouseRollCall,
  fetchHouseRollCall,
  fetchHouseVoteList,
  houseSubjects,
  includeHouseRow,
  type HouseVoteItem,
  type HouseVoteListRow,
  type HouseVoteMemberRow,
} from "./house.js";

const list = fixtureJson<{ houseRollCallVotes: HouseVoteListRow[] }>("house/house-vote-list.json").houseRollCallVotes;
const item = fixtureJson<{ houseRollCallVote: HouseVoteItem }>("house/house-vote-119-2-123.json").houseRollCallVote;
const members = fixtureJson<{ houseRollCallVoteMemberVotes: { results: HouseVoteMemberRow[] } }>("house/house-vote-119-2-123-members.json")
  .houseRollCallVoteMemberVotes.results;

describe("House vote list (real Congress.gov rows)", () => {
  it("keeps votes on a measure and drops quorum calls and votes on no measure", () => {
    assert.deepEqual(list.filter(includeHouseRow).map((r) => r.rollCallNumber), [74, 72, 71]);
    assert.equal(includeHouseRow(list.find((r) => r.voteType === "Quorum")!), false);
  });

  it("names the subject from the row", () => {
    assert.deepEqual(houseSubjects(list.find((r) => r.rollCallNumber === 72)!), [{ type: "bill", id: "119-s-" + list.find((r) => r.rollCallNumber === 72)!.legislationNumber }]);
  });
});

describe("buildHouseRollCall (real item + members)", () => {
  const vote = buildHouseRollCall(item, members, []);

  it("builds an amendment vote, amendment first", () => {
    assert.equal(vote.id, "119-h-2-123");
    assert.equal(vote.date, "2026-04-17T01:22:00-04:00");
    assert.equal(vote.outcome, "rejected");
    assert.deepEqual(vote.subjects, [{ type: "amendment", id: "119-hamdt-175" }, { type: "bill", id: "119-hres-1175" }]);
    assert.equal(vote.amendmentAuthor, "Austin Scott of Georgia Amendment");
  });

  it("takes the official totals from votePartyTotal", () => {
    assert.equal(vote.partyCounts.source, "official");
    assert.deepEqual(vote.partyCounts.parties.R, { affirmative: 196, negative: 12, present: 0, notVoting: 9 });
    assert.deepEqual(vote.officialCounts, { affirmative: 200, negative: 220, present: 0, notVoting: 11 });
  });

  it("groups sorted bioguide ids by verbatim cast, matching the totals", () => {
    assert.equal(vote.positions.Yea.length, 200);
    assert.equal(vote.positions.Nay.length, 220);
    assert.equal(vote.positions["Not Voting"].length, 11);
    assert.deepEqual([...vote.positions.Yea].sort(), vote.positions.Yea);
  });

  it("refuses an unknown cast", () => {
    assert.throws(() => buildHouseRollCall(item, [{ bioguideID: "X", voteCast: "Abstain" }], []), /unknown cast/);
  });
});

describe("fetching from Congress.gov", () => {
  const sandbox = createTempFs();
  const R = sandbox.root;
  beforeEach(() => sandbox.mount({ [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  const clientFor = (routes: Record<string, string>) =>
    new SourceClient({
      cacheDir: `${R}/cache`,
      congressApiKey: "k",
      sleep: async () => {},
      fetch: (async (url: string | URL) => {
        const u = new URL(String(url));
        const body = routes[u.pathname];
        return body ? new Response(body, { status: 200 }) : new Response("", { status: 404 });
      }) as typeof fetch,
    });

  it("fetches item and members (two requests)", async () => {
    const client = clientFor({
      "/v3/house-vote/119/2/123": fixtureText("house/house-vote-119-2-123.json"),
      "/v3/house-vote/119/2/123/members": fixtureText("house/house-vote-119-2-123-members.json"),
    });
    const { vote, recordParties } = await fetchHouseRollCall(client, 119, 2, 123);
    assert.equal(recordParties.A000055, "R");
    assert.equal(client.requests, 2);
    assert.equal(vote.sources.length, 2);
    assert.ok(vote.sources.every((s) => !s.url.includes("api_key")));
  });

  it("returns an empty list before a session's first vote", async () => {
    assert.deepEqual((await fetchHouseVoteList(clientFor({}), 120, 1)).rows, []);
  });

  it("fetches the list", async () => {
    const { rows } = await fetchHouseVoteList(clientFor({ "/v3/house-vote/119/2": fixtureText("house/house-vote-list.json") }), 119, 2);
    assert.equal(rows.length, list.length);
  });
});
