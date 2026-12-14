import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import fetchMock from "fetch-mock";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureText, mockLegislatorSources } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import { senateMenuUrl, senateVoteUrl } from "../congress/roll-calls.js";
import type { BillFile, RollCallVoteFile } from "../congress/congress-api.types.js";
import { congressesInPlay, runVotesSyncCommand, summaryMarkdown, votesSync, type VotesSyncOptions } from "./votes-sync.js";
import { billStatusFileUrl, parseBillStatus, type BillStatusRecord } from "../govinfo/bill-status.js";
import { sourceRefFor } from "../utils/source-ref.js";
import { keepLinkedAmendments, keepRetrievalTimes, linkAmendment, mergeVote } from "./votes-store.js";

const sandbox = createTempFs();
const R = sandbox.root;

/**
 * Real responses for a small 119th Congress: Senate vote 2-251 (S.J.Res. 197)
 * and House roll 2-123 (H.Amdt. 175 to H.Res. 1175), with every response for
 * their subjects. Congress.gov lists without a fixture answer with an empty
 * object (no rows); senate.gov paths without a fixture answer 404 (the
 * session-1 menu).
 */
function serve(overrides: Record<string, string> = {}): void {
  const congress: Record<string, string> = {
    "/v3/house-vote/119/2": fixtureText("house/house-vote-list-119-2-roll-123.json"),
    "/v3/house-vote/119/2/123": fixtureText("house/house-vote-119-2-123.json"),
    "/v3/house-vote/119/2/123/members": fixtureText("house/house-vote-119-2-123-members.json"),
    ...subjectRoutes("bill", "119-sjres-197", "/v3/bill/119/sjres/197"),
    ...subjectRoutes("bill", "119-hres-1175", "/v3/bill/119/hres/1175"),
    ...subjectRoutes("amendment", "119-hamdt-175", "/v3/amendment/119/hamdt/175"),
    ...overrides,
  };
  fetchMock.get("begin:https://api.congress.gov/v3/", (call) => {
    const body = congress[new URL(call.url).pathname];
    return body ?? "{}";
  });
  mockLegislatorSources();
  MockXmlUtils.setMissingAs404(true);
  MockXmlUtils.setMockData(senateMenuUrl(119, 2), fixtureText("senate/sync/vote_menu_119_2.xml"));
  MockXmlUtils.setMockData(senateVoteUrl(119, 2, 251), fixtureText("senate/vote_119_2_00251.xml"));
}

/** Routes for every response about one subject, from `src/fixtures/congress/{type}-{id}[-part].json`. */
function subjectRoutes(type: "bill" | "amendment", id: string, endpoint: string): Record<string, string> {
  const parts = type === "bill" ? ["", "actions", "titles", "summaries", "related"] : ["", "actions"];
  return Object.fromEntries(
    parts.map((p) => [p ? `${endpoint}/${p === "related" ? "relatedbills" : p}` : endpoint, fixtureText(`congress/${type}-${id}${p ? `-${p}` : ""}.json`)]),
  );
}

function options(extra: Partial<VotesSyncOptions> = {}): VotesSyncOptions {
  return {
    outDir: `${R}/data`,
    cacheDir: `${R}/cache`,
    congresses: [119],
    today: "2026-12-06",
    skipLegislators: true,
    fetchFunction: fetchMock.fetchHandler as typeof fetch,
    yamlUtils: MockYamlUtils as never,
    xmlUtils: MockXmlUtils as never,
    ...extra,
  };
}

/**
 * Congress.gov's bill list for the two bills above, in the list's real row
 * format (copied from a /bill/119 response, 2026-12-14) with each bill's own
 * values and the given update dates.
 */
function billList(dates: { sjres197: string; hres1175: string }): string {
  const row = (type: string, number: string, title: string, chamber: string, updateDate: string) => ({
    congress: 119,
    latestAction: { actionDate: updateDate, text: "" },
    number,
    originChamber: chamber,
    originChamberCode: chamber[0],
    title,
    type,
    updateDate,
    updateDateIncludingText: updateDate,
    url: `https://api.congress.gov/v3/bill/119/${type.toLowerCase()}/${number}?format=json`,
  });
  return JSON.stringify({
    bills: [row("SJRES", "197", "S.J.Res. 197", "Senate", dates.sjres197), row("HRES", "1175", "H.Res. 1175", "House", dates.hres1175)],
    pagination: { count: 2 },
  });
}

/**
 * The real Bill Status files for the two bills (src/fixtures/govinfo/), as the
 * baseline's downloader returns them.
 */
async function billStatus(congress: number, type: string): Promise<Map<string, BillStatusRecord>> {
  const out = new Map<string, BillStatusRecord>();
  for (const [t, n] of [["sjres", "197"], ["hres", "1175"]]) {
    if (t !== type) continue;
    const xml = fixtureText(`govinfo/BILLSTATUS-119${t}${n}.xml`);
    out.set(`${t}${n}`, parseBillStatus(xml, sourceRefFor(billStatusFileUrl(congress, t, n), xml))!);
  }
  return out;
}

const read = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(R, "data", rel), "utf8")) as T;

describe("votesSync (offline, real responses)", () => {
  before(() => setupTestEnvironment());
  after(() => cleanupTestEnvironment());
  beforeEach(() => {
    fetchMock.hardReset();
    sandbox.mount({ [`${R}/data`]: {}, [`${R}/cache`]: {} });
  });
  afterEach(() => {
    fetchMock.hardReset();
    MockYamlUtils.reset();
    MockXmlUtils.reset();
    sandbox.restore();
  });

  it("writes votes, subjects and rosters, and passes the checks", async () => {
    serve();
    const report = await votesSync(options());
    assert.deepEqual(report.checks.errors, []);
    assert.equal(report.written, true);
    assert.deepEqual([...report.added].filter((id) => /^119-[hs]-\d-/.test(id)).sort(), ["119-h-2-123", "119-s-2-251"]);
    const v = read<RollCallVoteFile>("119/votes/119-h-2-123.json");
    assert.deepEqual(v.subjects.map((s) => s.id), ["119-hamdt-175", "119-hres-1175"]);
    assert.equal(v.revision, 1);
    assert.ok(v.sources.every((s) => !s.url.includes("api_key") && s.sha256.length === 64));
    const amendment = read<{ voteIds: string[]; amends: { id: string } }>("119/amendments/119-hamdt-175.json");
    assert.ok(amendment.voteIds.includes("119-h-2-123"));
    assert.ok(read<BillFile>("119/bills/119-hres-1175.json").voteIds.includes("119-h-2-123"));
    assert.ok(read<BillFile>("119/bills/119-sjres-197.json").voteIds.includes("119-s-2-251"));
    assert.ok(read<{ seats: unknown[] }>("119/rosters/senate.json").seats.length > 100);
  });

  it("changes nothing on a second run with the same sources", async () => {
    serve();
    await votesSync(options());
    const before = fs.readFileSync(path.join(R, "data/119/votes/119-s-2-251.json"), "utf8");
    const report = await votesSync(options());
    assert.deepEqual(report.added, []);
    assert.deepEqual(report.corrected, []);
    assert.equal(fs.readFileSync(path.join(R, "data/119/votes/119-s-2-251.json"), "utf8"), before);
  });

  it("writes nothing when a check fails", async () => {
    // A member list that lost one member: positions no longer match the official counts
    const members = JSON.parse(fixtureText("house/house-vote-119-2-123-members.json"));
    members.houseRollCallVoteMemberVotes.results.pop();
    serve({ "/v3/house-vote/119/2/123/members": JSON.stringify(members) });
    const report = await votesSync(options());
    assert.equal(report.written, false);
    assert.ok(report.checks.errors.some((e) => e.check === 1 && e.id === "119-h-2-123"));
    assert.equal(fs.existsSync(path.join(R, "data/119")), false);
  });

  it("honours --limit: few roll calls, only their subjects, not recorded as the last run", async () => {
    serve();
    const listed: string[] = [];
    const report = await votesSync(options({ limit: 0 }));
    assert.deepEqual(report.added, []);
    assert.deepEqual(report.checks.errors, []);
    for (const call of fetchMock.callHistory.calls()) listed.push(new URL(call.url).pathname);
    assert.ok(!listed.some((p) => /^\/v3\/(bill|nomination|treaty)\/119$/.test(p)), "no subject listing");
    assert.equal(fs.existsSync(path.join(R, "data/votes-sync-state.json")), false);

    const full = await votesSync(options());
    assert.ok(full.added.includes("119-h-2-123"));
    assert.ok(fs.existsSync(path.join(R, "data/votes-sync-state.json")));
  });


  it("first run: bills come from their Bill Status files, and from Congress.gov only where it shows something newer", async () => {
    // S.J.Res. 197's bulk record is from 2026-10-02 and the list shows that day; H.Res. 1175's list date is later than its bulk record
    serve({ "/v3/bill/119": billList({ sjres197: "2026-10-02", hres1175: "2026-12-05" }) });
    const report = await votesSync(options({ billStatus }));
    assert.deepEqual(report.checks.errors, []);
    assert.deepEqual(report.bulk, { bills: 1, amendments: 0, fromApi: 1 });
    const paths = fetchMock.callHistory.calls().map((c) => new URL(c.url).pathname);
    assert.ok(!paths.some((p) => p.startsWith("/v3/bill/119/sjres/197")), "S.J.Res. 197 is read from its Bill Status file");
    assert.ok(paths.includes("/v3/bill/119/hres/1175/actions"), "H.Res. 1175 is newer on Congress.gov");
    const sjres = read<BillFile>("119/bills/119-sjres-197.json");
    assert.deepEqual(sjres.sources.map((s) => s.url), [billStatusFileUrl(119, "sjres", 197)]);
    assert.ok(sjres.voteIds.includes("119-s-2-251"));
    assert.ok(read<BillFile>("119/bills/119-hres-1175.json").sources[0].url.startsWith("https://api.congress.gov/"));
    assert.ok(read<{ lastRun: Record<string, string> }>("votes-sync-state.json").lastRun["119"]);
  });

  it("an incremental run with few changed bills uses Congress.gov alone", async () => {
    serve({ "/v3/bill/119": billList({ sjres197: "2026-10-02", hres1175: "2026-12-05" }) });
    fs.mkdirSync(path.join(R, "data"), { recursive: true });
    fs.writeFileSync(path.join(R, "data/votes-sync-state.json"), JSON.stringify({ lastRun: { "119": "2026-12-01T00:00:00.000Z" } }));
    let downloads = 0;
    const report = await votesSync(options({ billStatus: async (c, t) => (downloads++, billStatus(c, t)) }));
    assert.equal(downloads, 0);
    assert.equal(report.bulk, undefined);
    assert.ok(read<BillFile>("119/bills/119-sjres-197.json").sources[0].url.startsWith("https://api.congress.gov/"));
  });

  it("reads the sync state from the old cache location once, and writes it to the data directory", async () => {
    serve();
    fs.mkdirSync(path.join(R, "cache"), { recursive: true });
    fs.writeFileSync(path.join(R, "cache/votes-sync-state.json"), JSON.stringify({ lastRun: { "119": "2026-12-01T00:00:00.000Z" } }));
    await votesSync(options());
    const calls = fetchMock.callHistory.calls().map((c) => new URL(c.url));
    assert.ok(calls.some((u) => u.pathname === "/v3/bill/119" && u.searchParams.get("fromDateTime") === "2026-12-01T00:00:00Z"), "lists only bills changed since the carried-over run");
    assert.ok(fs.existsSync(path.join(R, "data/votes-sync-state.json")));
  });

  it("leaves out Senate votes on nominations without downloading them, unless asked", async () => {
    // The trimmed real session-1 menu lists three nomination votes (one en bloc) and H.R. 5371; with only the nominations, nothing is fetched
    const menu = fixtureText("senate/vote_menu_119_1_trimmed.xml").replace(/\s*<vote>(?:(?!<\/vote>)[\s\S])*H\.R\. 5371[\s\S]*?<\/vote>/, "");
    serve();
    MockXmlUtils.setMockData(senateMenuUrl(119, 1), menu);
    const report = await votesSync(options());
    assert.deepEqual(report.checks.errors, []);
    assert.ok(!report.added.some((id) => id.startsWith("119-s-1-")));
    const listed = fetchMock.callHistory.calls().map((c) => new URL(c.url).pathname);
    assert.ok(!listed.includes("/v3/nomination/119") && !listed.includes("/v3/treaty/119"), "nominations and treaties are not listed");
    // With nominations, the sync asks senate.gov for those votes (absent here: a 404)
    await assert.rejects(votesSync(options({ includeNominations: true })), (e: Error & { status?: number }) => e.status === 404);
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

describe("linkAmendment / keepLinkedAmendments", () => {
  // Senate roll 119-s-1-305: "Motion to Invoke Cloture: Amdt. No. 2307 to S. 1582", with <amendment_number> left blank
  const bill = { type: "bill", id: "119-s-1582" } as const;
  const amendment = { type: "amendment", id: "119-samdt-2307" } as const;
  const vote = { id: "119-s-1-305", kind: "roll-call", subjects: [bill], revision: 1 } as unknown as RollCallVoteFile;

  it("names the amendment first, once", () => {
    const linked = linkAmendment(vote, amendment);
    assert.deepEqual(linked.subjects, [amendment, bill]);
    assert.equal(linkAmendment(linked, amendment), linked);
    assert.deepEqual(vote.subjects, [bill]);
  });

  it("keeps a linked amendment when a re-fetched record still names none", () => {
    const onFile = linkAmendment(vote, amendment);
    assert.deepEqual(keepLinkedAmendments(vote, onFile).subjects, [amendment, bill]);
    assert.equal(mergeVote(keepLinkedAmendments(vote, onFile), onFile).corrected, false);
  });

  it("lets the record decide once it names an amendment, and passes a first fetch through", () => {
    const other = { type: "amendment", id: "119-samdt-2400" } as const;
    const named = { ...vote, subjects: [other, bill] };
    assert.equal(keepLinkedAmendments(named, linkAmendment(vote, amendment)), named);
    assert.equal(keepLinkedAmendments(vote, undefined), vote);
  });
});

describe("summaryMarkdown", () => {
  it("lists changes with links and the check summary", () => {
    const md = summaryMarkdown(
      { congresses: [119], added: ["119-s-2-251"], corrected: [], subjectsWritten: ["119-sjres-197"], legislatorsWritten: 0, checks: { errors: [], warnings: [] }, written: true, requests: 3 },
      (id) => (id === "119-s-2-251" ? "https://www.senate.gov/x.xml" : undefined),
    );
    assert.match(md, /Votes added: 1/);
    assert.match(md, /\[`119-s-2-251`\]\(https:\/\/www\.senate\.gov\/x\.xml\)/);
    assert.match(md, /Checks: 0 error/);
  });
});

describe("runVotesSyncCommand", () => {
  it("refuses to run without an API key or with bad numbers", async () => {
    const saved = process.env.CONGRESS_API_KEY;
    delete process.env.CONGRESS_API_KEY;
    assert.equal(await runVotesSyncCommand({}), 1);
    process.env.CONGRESS_API_KEY = "k";
    assert.equal(await runVotesSyncCommand({ congress: "abc" }), 1);
    assert.equal(await runVotesSyncCommand({ limit: "-1" }), 1);
    if (saved === undefined) delete process.env.CONGRESS_API_KEY;
    else process.env.CONGRESS_API_KEY = saved;
  });
});
