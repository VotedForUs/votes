import { describe, it, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureJson, fixtureLegislatorsApi, fixtureText } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import { XmlUtils } from "../utils/xml-utils.js";
import type { HouseMembersResponse, HouseVoteListResponse, HouseVoteResponse } from "../api-congress-gov/abstract-api.types.js";
import type { Legislators } from "../legislators/legislators.js";
import type { SenateRollCallVoteXml, SenateVoteMenuXml } from "./congress-raw-files.types.js";
import {
  buildHouseRollCall,
  buildSenateRollCall,
  houseRecordParties,
  houseSubjects,
  includeHouseRow,
  includeSenateEntry,
  isSenateVoteXml,
  nominationsOnly,
  parseSenateMenu,
  senateMenuUrl,
  senateVoteUrl,
} from "./roll-calls.js";

const sandbox = createTempFs();
const src = { url: "u", retrieved: "r", sha256: "s" };
let legislators: Legislators;
const lis = (id: string) => legislators.bioguideIdFromLisMemberId(id);
const senate = (file: string) => buildSenateRollCall(XmlUtils.parse<SenateRollCallVoteXml>(fixtureText(`senate/${file}`)), src, lis);

before(async () => {
  setupTestEnvironment();
  sandbox.mount({});
  legislators = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/cache`);
});
after(() => {
  MockYamlUtils.reset();
  MockXmlUtils.reset();
  sandbox.restore();
  cleanupTestEnvironment();
});

describe("Senate vote menu (real XML)", () => {
  const entries = parseSenateMenu(XmlUtils.parse<SenateVoteMenuXml>(fixtureText("senate/vote_menu_119_2.xml")));

  it("parses rows in menu order", () => {
    assert.deepEqual([entries[0].congress, entries[0].session, entries[0].voteNumber, entries[0].issue], [119, 2, 293, "S.Res. 979"]);
    assert.ok(entries.every(includeSenateEntry));
  });

  it("lists every matter of an en-bloc vote", () => {
    const enBloc = entries.find((e) => e.voteNumber === 655)!;
    assert.deepEqual(enBloc.issues, ["PN416-9", "PN141-12", "PN499-12"]);
    assert.deepEqual([enBloc.question, enBloc.result], ["On the Nomination", "Confirmed"]);
  });

  it("rejects other XML and builds the senate.gov URLs", () => {
    assert.throws(() => parseSenateMenu({} as SenateVoteMenuXml));
    assert.equal(senateMenuUrl(119, 2), "https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml");
    assert.equal(senateVoteUrl(119, 2, 251), "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00251.xml");
  });
});

describe("buildSenateRollCall (real vote XML)", () => {
  it("builds a procedural vote on a joint resolution", () => {
    const { vote, unresolvedLis, recordParties } = senate("vote_119_2_00251.xml");
    assert.deepEqual(unresolvedLis, []);
    assert.equal(Object.keys(recordParties).length, 100);
    assert.equal(vote.id, "119-s-2-251");
    assert.equal(vote.date, "2026-09-29T14:21:00-04:00");
    assert.equal(vote.question, "On the Motion to Proceed");
    assert.equal(vote.outcome, "rejected");
    assert.deepEqual(vote.subjects, [{ type: "bill", id: "119-sjres-197" }]);
    assert.deepEqual(vote.officialCounts, { affirmative: 48, negative: 51, present: 0, notVoting: 1 });
    assert.deepEqual(vote.partyCounts.parties.D, { affirmative: 45, negative: 0, present: 0, notVoting: 0 });
    assert.equal(vote.positions.Yea.length, 48);
    assert.deepEqual([...vote.positions.Nay].sort(), vote.positions.Nay);
    assert.equal(vote.tieBreaker, null);
    assert.equal(vote.sourceUpdated, "2026-09-29T15:17:00-04:00");
  });

  it("puts the amendment first, then the measure it amends", () => {
    assert.deepEqual(senate("vote_119_1_00310.xml").vote.subjects, [{ type: "amendment", id: "119-samdt-2307" }, { type: "bill", id: "119-s-1582" }]);
  });

  it("records a Vice President's tie-breaking vote", () => {
    assert.deepEqual(senate("vote_119_1_00391.xml").vote.tieBreaker, { by: "Vice President of the United States", cast: "Yea" });
  });

  it("keeps every nomination of an en-bloc vote as a subject", () => {
    const { vote } = senate("vote_119_1_00523.xml");
    assert.ok(vote.subjects.length > 40);
    assert.ok(vote.subjects.every((s) => s.type === "nomination"));
    assert.deepEqual(vote.subjects[0], { type: "nomination", id: "119-pn-25-28" });
  });

  it("matches positions to the official count on every fixture", () => {
    for (const f of ["vote_119_2_00251.xml", "vote_119_1_00310.xml", "vote_119_1_00391.xml", "vote_119_1_00523.xml"]) {
      const { vote } = senate(f);
      const c = vote.officialCounts;
      assert.equal(Object.values(vote.positions).flat().length, c.affirmative + c.negative + c.present + c.notVoting, f);
    }
  });

  it("reports LIS ids that map to no member", () => {
    const { unresolvedLis, vote } = buildSenateRollCall(XmlUtils.parse(fixtureText("senate/vote_119_2_00251.xml")), src, () => undefined);
    assert.equal(unresolvedLis.length, 100);
    assert.deepEqual(vote.positions, {});
  });

  it("rejects a document that is not a vote", () => {
    assert.equal(isSenateVoteXml(fixtureText("senate/vote_not_available.html")), false);
    assert.throws(() => buildSenateRollCall({} as SenateRollCallVoteXml, src, lis));
  });
});

describe("House roll calls (real Congress.gov responses)", () => {
  const list = fixtureJson<HouseVoteListResponse>("house/house-vote-list.json").houseRollCallVotes;
  const item = fixtureJson<HouseVoteResponse>("house/house-vote-119-2-123.json").houseRollCallVote;
  const members = fixtureJson<HouseMembersResponse>("house/house-vote-119-2-123-members.json").houseRollCallVoteMemberVotes.results;
  const vote = buildHouseRollCall(item, members, []);

  it("keeps votes on a measure and drops quorum calls and votes on no measure", () => {
    assert.deepEqual(list.filter(includeHouseRow).map((r) => r.rollCallNumber), [74, 72, 71]);
    assert.equal(includeHouseRow(list.find((r) => r.voteType === "Quorum")!), false);
    const row72 = list.find((r) => r.rollCallNumber === 72)!;
    assert.deepEqual(houseSubjects(row72), [{ type: "bill", id: `119-s-${row72.legislationNumber}` }]);
  });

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
    assert.deepEqual([vote.positions.Yea.length, vote.positions.Nay.length, vote.positions["Not Voting"].length], [200, 220, 11]);
    assert.deepEqual([...vote.positions.Yea].sort(), vote.positions.Yea);
    assert.equal(houseRecordParties(members).A000055, "R");
  });

  it("refuses an unknown cast", () => {
    assert.throws(() => buildHouseRollCall(item, [{ ...members[0], voteCast: "Abstain" }], []), /unknown cast/);
  });
});

describe("nominationsOnly (real menu rows)", () => {
  it("is true for votes on nominations only, en bloc included, and false for a bill", () => {
    const entries = parseSenateMenu(XmlUtils.parse(fixtureText("senate/vote_menu_119_1_trimmed.xml")));
    assert.deepEqual(entries.map((e) => [e.voteNumber, nominationsOnly(e)]), [[659, true], [658, true], [655, true], [618, false]]);
    assert.equal(nominationsOnly({ ...entries[3], issues: ["Treaty Doc. 119-1"] }), true);
    assert.equal(nominationsOnly({ ...entries[3], issues: ["PN12", "H.R. 1"] }), false);
    assert.equal(nominationsOnly({ ...entries[3], issues: [] }), false);
  });
});
