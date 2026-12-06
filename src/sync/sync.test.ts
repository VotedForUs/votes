import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureText } from "../test-utils/fixtures.js";
import { senateMenuUrl, senateVoteUrl } from "../sources/senate.js";
import { congressesInPlay, votesSync, type VotesSyncOptions } from "./sync.js";
import { mergeVote, keepRetrievalTimes } from "./store.js";
import type { BillFile, RollCallVoteFile } from "../model/types.js";

const sandbox = createTempFs();
const R = sandbox.root;

/**
 * Real responses for a small 119th Congress: Senate votes 1-310, 1-391, 2-251,
 * House roll 2-123, S.Amdt. 2307. Every other Congress.gov path answers with an
 * empty object (an empty list, a subject with no actions); senate.gov paths
 * without a fixture answer 404.
 */
function routes(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "/v3/congress/current": fixtureText("congress/congress-current.json"),
    "https://unitedstates.github.io/congress-legislators/legislators-current.yaml": fixtureText("legislators/legislators-current.yaml"),
    "https://unitedstates.github.io/congress-legislators/legislators-historical.yaml": fixtureText("legislators/legislators-historical.yaml"),
    "https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml": fixtureText("senate/cvc_member_data.xml"),
    [senateMenuUrl(119, 1)]: fixtureText("senate/sync/vote_menu_119_1.xml"),
    [senateMenuUrl(119, 2)]: fixtureText("senate/sync/vote_menu_119_2.xml"),
    [senateVoteUrl(119, 1, 310)]: fixtureText("senate/vote_119_1_00310.xml"),
    [senateVoteUrl(119, 1, 391)]: fixtureText("senate/vote_119_1_00391.xml"),
    [senateVoteUrl(119, 2, 251)]: fixtureText("senate/vote_119_2_00251.xml"),
    "/v3/house-vote/119/2": fixtureText("house/house-vote-list-119-2-roll-123.json"),
    "/v3/house-vote/119/2/123": fixtureText("house/house-vote-119-2-123.json"),
    "/v3/house-vote/119/2/123/members": fixtureText("house/house-vote-119-2-123-members.json"),
    "/v3/amendment/119/samdt/2307": fixtureText("congress/amendment-119-samdt-2307.json"),
    "/v3/amendment/119/samdt/2307/actions": fixtureText("congress/amendment-119-samdt-2307-actions.json"),
    ...overrides,
  };
}

function options(table: Record<string, string>, extra: Partial<VotesSyncOptions> = {}): VotesSyncOptions {
  return {
    outDir: `${R}/data`,
    cacheDir: `${R}/cache`,
    congressApiKey: "k",
    today: "2026-12-06",
    skipLegislators: true,
    fetch: (async (url: string | URL) => {
      const u = new URL(String(url));
      const body = table[`${u.origin}${u.pathname}`] ?? table[u.pathname];
      if (body !== undefined) return new Response(body, { status: 200 });
      return u.hostname === "api.congress.gov" ? new Response("{}", { status: 200 }) : new Response("", { status: 404 });
    }) as typeof fetch,
    ...extra,
  };
}

const read = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(R, "data", rel), "utf8")) as T;

describe("votesSync (offline, real responses)", () => {
  beforeEach(() => sandbox.mount({ [`${R}/data`]: {}, [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  it("writes votes, subjects and rosters, and passes the checks", async () => {
    const report = await votesSync(options(routes()));
    assert.deepEqual(report.checks.errors, []);
    assert.equal(report.written, true);
    assert.deepEqual(report.congresses, [119]);
    assert.deepEqual([...report.added].sort(), ["119-h-2-123", "119-s-1-310", "119-s-1-391", "119-s-2-251"]);

    const v = read<RollCallVoteFile>("119/votes/119-s-1-310.json");
    assert.deepEqual(v.subjects.map((s) => s.id), ["119-samdt-2307", "119-s-1582"]);
    assert.equal(v.revision, 1);
    const amendment = read<{ voteIds: string[]; amends: { id: string } }>("119/amendments/119-samdt-2307.json");
    assert.ok(amendment.voteIds.includes("119-s-1-310"));
    assert.equal(amendment.amends.id, "119-s-1582");
    assert.deepEqual(read<BillFile>("119/bills/119-hres-1175.json").voteIds, ["119-h-2-123"]);
    assert.equal(read<{ seats: unknown[] }>("119/rosters/senate.json").seats.length > 100, true);
  });

  it("changes nothing on a second run with the same sources", async () => {
    await votesSync(options(routes()));
    const before = fs.readFileSync(path.join(R, "data/119/votes/119-s-2-251.json"), "utf8");
    const report = await votesSync(options(routes()));
    assert.deepEqual(report.added, []);
    assert.deepEqual(report.corrected, []);
    assert.equal(fs.readFileSync(path.join(R, "data/119/votes/119-s-2-251.json"), "utf8"), before);
  });

  it("writes nothing when a check fails", async () => {
    // A roll call whose member list lost one member: positions no longer match the official counts.
    const members = JSON.parse(fixtureText("house/house-vote-119-2-123-members.json"));
    members.houseRollCallVoteMemberVotes.results.pop();
    const report = await votesSync(options(routes({ "/v3/house-vote/119/2/123/members": JSON.stringify(members) })));
    assert.equal(report.written, false);
    assert.ok(report.checks.errors.some((e) => e.check === 1 && e.id === "119-h-2-123"));
    assert.equal(fs.existsSync(path.join(R, "data/119")), false);
  });

  it("honours --limit", async () => {
    const report = await votesSync(options(routes(), { limit: 1 }));
    assert.deepEqual([...report.added].sort(), ["119-h-2-123", "119-s-1-310"]);
    assert.deepEqual(report.checks.errors, []);
  });
});

describe("congressesInPlay", () => {
  it("keeps the previous Congress for 90 days after a changeover", () => {
    assert.deepEqual(congressesInPlay(119, "2026-12-06"), [119]);
    assert.deepEqual(congressesInPlay(120, "2027-01-04"), [119, 120]);
    assert.deepEqual(congressesInPlay(120, "2027-04-03"), [120]);
  });
});

describe("mergeVote", () => {
  const base = { id: "119-s-2-1", sources: [{ url: "u", retrieved: "2026-01-01", sha256: "a" }], revision: 1 } as unknown as RollCallVoteFile;
  it("keeps the previous file when only the retrieval time moved", () => {
    const next = { ...base, sources: [{ url: "u", retrieved: "2026-02-02", sha256: "a" }] };
    assert.equal(mergeVote(next, base).vote, base);
  });
  it("bumps the revision on a correction", () => {
    const next = { ...base, result: "changed", sources: [{ url: "u", retrieved: "2026-02-02", sha256: "b" }] } as RollCallVoteFile;
    const merged = mergeVote(next, base);
    assert.equal(merged.corrected, true);
    assert.equal(merged.vote.revision, 2);
  });
  it("keeps retrieval times of unchanged sources", () => {
    assert.deepEqual(keepRetrievalTimes([{ url: "u", retrieved: "new", sha256: "a" }], [{ url: "u", retrieved: "old", sha256: "a" }]), [{ url: "u", retrieved: "old", sha256: "a" }]);
  });
});
