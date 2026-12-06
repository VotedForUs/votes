import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { fixtureLegislators, fixtureSenateMembers, fixtureText } from "../test-utils/fixtures.js";
import { buildRoster, RosterIndex } from "../build/rosters.js";
import { SourceClient, SourceUnavailableError } from "./client.js";
import {
  buildSenateRollCall,
  fetchSenateMenu,
  fetchSenateRollCall,
  includeSenateEntry,
  isSenateVoteXml,
  parseSenateMenu,
  senateMenuUrl,
  senateVoteUrl,
} from "./senate.js";

const roster = new RosterIndex(buildRoster(119, "senate", fixtureLegislators(), fixtureSenateMembers(), []));
const ref = { url: "u", retrieved: "r", sha256: "s" };
const build = (file: string) => buildSenateRollCall(fixtureText(`senate/${file}`), ref, roster);

describe("Senate vote menu", () => {
  const entries = parseSenateMenu(fixtureText("senate/vote_menu_119_2.xml"));

  it("parses rows in menu order", () => {
    assert.equal(entries[0].congress, 119);
    assert.equal(entries[0].session, 2);
    assert.equal(entries[0].voteNumber, 293);
    assert.equal(entries[0].issue, "S.Res. 979");
    assert.ok(entries.every(includeSenateEntry));
  });

  it("lists every matter of an en-bloc vote", () => {
    const enBloc = entries.find((e) => e.voteNumber === 655)!;
    assert.deepEqual(enBloc.issues, ["PN416-9", "PN141-12", "PN499-12"]);
    assert.equal(enBloc.question, "On the Nomination");
    assert.equal(enBloc.result, "Confirmed");
  });

  it("rejects other XML", () => {
    assert.throws(() => parseSenateMenu("<other/>"));
  });

  it("builds the senate.gov URLs", () => {
    assert.equal(senateMenuUrl(119, 2), "https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml");
    assert.equal(senateVoteUrl(119, 2, 251), "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00251.xml");
  });
});

describe("buildSenateRollCall (real vote XML)", () => {
  it("builds a procedural vote on a joint resolution", () => {
    const { vote, unresolvedLis, recordParties } = build("vote_119_2_00251.xml");
    assert.deepEqual(unresolvedLis, []);
    assert.equal(Object.keys(recordParties).length, 100);
    assert.equal(vote.id, "119-s-2-251");
    assert.equal(vote.date, "2026-09-29T14:21:00-04:00");
    assert.equal(vote.question, "On the Motion to Proceed");
    assert.equal(vote.outcome, "rejected");
    assert.deepEqual(vote.subjects, [{ type: "bill", id: "119-sjres-197" }]);
    assert.deepEqual(vote.officialCounts, { affirmative: 48, negative: 51, present: 0, notVoting: 1 });
    assert.equal(vote.partyCounts.source, "derived-from-positions");
    assert.deepEqual(vote.partyCounts.parties.D, { affirmative: 45, negative: 0, present: 0, notVoting: 0 });
    assert.equal(vote.positions.Yea.length, 48);
    assert.deepEqual([...vote.positions.Nay].sort(), vote.positions.Nay);
    assert.equal(vote.tieBreaker, null);
    assert.equal(vote.sourceUpdated, "2026-09-29T15:17:00-04:00");
  });

  it("puts the amendment first, then the measure it amends", () => {
    const { vote } = build("vote_119_1_00310.xml");
    assert.deepEqual(vote.subjects, [{ type: "amendment", id: "119-samdt-2307" }, { type: "bill", id: "119-s-1582" }]);
  });

  it("records a Vice President's tie-breaking vote", () => {
    const { vote } = build("vote_119_1_00391.xml");
    assert.deepEqual(vote.tieBreaker, { by: "Vice President of the United States", cast: "Yea" });
  });

  it("keeps every nomination of an en-bloc vote as a subject", () => {
    const { vote } = build("vote_119_1_00523.xml");
    assert.ok(vote.subjects.length > 40);
    assert.ok(vote.subjects.every((s) => s.type === "nomination"));
    assert.deepEqual(vote.subjects[0], { type: "nomination", id: "119-pn-25-28" });
  });

  it("matches positions to the official count on every fixture", () => {
    for (const f of ["vote_119_2_00251.xml", "vote_119_1_00310.xml", "vote_119_1_00391.xml", "vote_119_1_00523.xml"]) {
      const { vote } = build(f);
      const c = vote.officialCounts;
      assert.equal(Object.values(vote.positions).flat().length, c.affirmative + c.negative + c.present + c.notVoting, f);
    }
  });

  it("reports LIS ids no roster seat carries", () => {
    const empty = new RosterIndex({ congress: 119, chamber: "senate", congressStart: "2025-01-03", congressEnd: "2027-01-03", seats: [], sources: [] });
    const { unresolvedLis, vote } = buildSenateRollCall(fixtureText("senate/vote_119_2_00251.xml"), ref, empty);
    assert.equal(unresolvedLis.length, 100);
    assert.deepEqual(vote.positions, {});
  });

  it("rejects a document that is not a vote", () => {
    assert.equal(isSenateVoteXml(fixtureText("senate/vote_not_available.html")), false);
    assert.throws(() => buildSenateRollCall("<other/>", ref, roster));
  });
});

describe("fetching from senate.gov", () => {
  const sandbox = createTempFs();
  const R = sandbox.root;
  beforeEach(() => sandbox.mount({ [`${R}/cache`]: {} }));
  afterEach(() => sandbox.restore());

  const clientFor = (routes: Record<string, { status: number; body: string }>) =>
    new SourceClient({
      cacheDir: `${R}/cache`,
      sleep: async () => {},
      fetch: (async (url: string | URL) => {
        const r = routes[String(url)];
        return r ? new Response(r.body, { status: r.status }) : new Response("", { status: 404 });
      }) as typeof fetch,
    });

  it("returns no entries for a menu that does not exist yet", async () => {
    assert.deepEqual((await fetchSenateMenu(clientFor({}), 120, 1)).entries, []);
  });

  it("fetches a menu", async () => {
    const client = clientFor({ [senateMenuUrl(119, 2)]: { status: 200, body: fixtureText("senate/vote_menu_119_2.xml") } });
    const { entries, source } = await fetchSenateMenu(client, 119, 2);
    assert.equal(entries.length, 5);
    assert.equal(source?.ref.url, senateMenuUrl(119, 2));
  });

  it("fetches a vote, and treats the not-available page as unavailable", async () => {
    const client = clientFor({
      [senateVoteUrl(119, 2, 251)]: { status: 200, body: fixtureText("senate/vote_119_2_00251.xml") },
      [senateVoteUrl(119, 2, 999)]: { status: 200, body: fixtureText("senate/vote_not_available.html") },
    });
    assert.equal((await fetchSenateRollCall(client, 119, 2, 251, roster)).vote.id, "119-s-2-251");
    await assert.rejects(fetchSenateRollCall(client, 119, 2, 999, roster), SourceUnavailableError);
  });
});
