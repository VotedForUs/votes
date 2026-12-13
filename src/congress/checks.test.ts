import { describe, it, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { createTempFs } from "../test-utils/temp-fs.js";
import { setupTestEnvironment, cleanupTestEnvironment } from "../test-setup.js";
import { fixtureLegislatorsApi, fixtureText } from "../test-utils/fixtures.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";
import { XmlUtils } from "../utils/xml-utils.js";
import { RosterIndex } from "../legislators/roster.js";
import { buildSenateRollCall, type SenateBuild } from "./roll-calls.js";
import type { BillFile, RollCallVoteFile, SubjectFile, UnrecordedVoteFile, VoteFile } from "./congress-api.types.js";
import { countPositions, formatChecks, runChecks } from "./checks.js";

const sandbox = createTempFs();
let rosters: Map<string, RosterIndex>;
let built: SenateBuild;
let vote251: RollCallVoteFile;

before(async () => {
  setupTestEnvironment();
  sandbox.mount({});
  const legislators = await fixtureLegislatorsApi(globalThis.fetch, `${sandbox.root}/cache`);
  rosters = new Map([["119-senate", new RosterIndex(await legislators.getRoster("senate"))]]);
  built = buildSenateRollCall(XmlUtils.parse(fixtureText("senate/vote_119_2_00251.xml")), { url: "u", retrieved: "r", sha256: "s" }, (lis) => legislators.bioguideIdFromLisMemberId(lis));
  vote251 = built.vote;
});
after(() => {
  MockYamlUtils.reset();
  MockXmlUtils.reset();
  sandbox.restore();
  cleanupTestEnvironment();
});

const bill = (voteIds: string[]): BillFile => ({
  id: "119-sjres-197", congress: 119, type: "sjres", number: 197, title: "t", titles: [], crsSummaries: [], relatedBills: [], laws: [],
  status: "inProgress", timeline: [], finalVotes: {}, voteIds, sources: [],
});
const clone = (v: RollCallVoteFile): RollCallVoteFile => JSON.parse(JSON.stringify(v));
const run = (votes: VoteFile[], subjects: SubjectFile[], extra = {}) =>
  runChecks({ votes: new Map(votes.map((v) => [v.id, v])), subjects: new Map(subjects.map((s) => [s.id, s])), rosters, ...extra });

describe("runChecks", () => {
  it("passes a real Senate roll call with its bill", () => {
    const r = run([vote251], [bill([vote251.id])], { recordParties: new Map([[vote251.id, built.recordParties]]), indexedRollCalls: new Set([vote251.id]) });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(countPositions(vote251), vote251.officialCounts);
  });

  it("1: a dropped position", () => {
    const v = clone(vote251);
    v.positions.Yea.pop();
    assert.deepEqual(run([v], [bill([v.id])]).errors.map((e) => [e.check, e.message]), [[1, "affirmative: 47 positions, official count 48"]]);
  });

  it("1: unresolved LIS ids", () => {
    assert.equal(run([vote251], [bill([vote251.id])], { unresolvedLis: new Map([[vote251.id, ["S999"]]]) }).errors[0].check, 1);
  });

  it("2: a member in two casts", () => {
    const v = clone(vote251);
    v.positions.Nay[0] = v.positions.Yea[0];
    v.officialCounts.negative = v.positions.Nay.length;
    assert.ok(run([v], [bill([v.id])]).errors.some((e) => e.check === 2));
  });

  it("3: a member not seated that day", () => {
    const v = clone(vote251);
    v.positions.Yea[0] = "K000401"; // a House member
    assert.ok(run([v], [bill([v.id])]).errors.some((e) => e.check === 3 && e.message.startsWith("K000401")));
  });

  it("3: a member whose seat ended the day before is a warning; two days before is an error", () => {
    const who = vote251.positions.Yea[0];
    const day = vote251.date.slice(0, 10);
    const shifted = (days: number) => {
      const d = new Date(`${day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - days);
      return d.toISOString().slice(0, 10);
    };
    const endingOn = (end: string) => {
      const roster = rosters.get("119-senate")!.roster;
      const seats = roster.seats.map((s) => (s.bioguide === who && s.start <= day && day <= s.end ? { ...s, end } : s));
      return new Map([["119-senate", new RosterIndex({ ...roster, seats })]]);
    };
    const dayBefore = run([vote251], [bill([vote251.id])], { rosters: endingOn(shifted(1)) });
    assert.deepEqual(dayBefore.errors, []);
    assert.deepEqual(dayBefore.warnings.map((w) => [w.check, w.message]), [[3, `${who} is on the roll call, but the roster's seat ended ${shifted(1)}`]]);
    const twoDaysBefore = run([vote251], [bill([vote251.id])], { rosters: endingOn(shifted(2)) });
    assert.deepEqual(twoDaysBefore.errors.map((e) => [e.check, e.message]), [[3, `${who} is not seated in the senate on ${day}`]]);
  });

  it("4: a party label that disagrees with the roster is a warning", () => {
    const who = vote251.positions.Yea[0];
    const r = run([vote251], [bill([vote251.id])], { recordParties: new Map([[vote251.id, { [who]: "L" }]]) });
    assert.deepEqual(r.errors, []);
    assert.equal(r.warnings[0].check, 4);
  });

  it("5: missing subject file, missing vote file, one-way references", () => {
    assert.ok(run([vote251], []).errors.some((e) => e.check === 5 && /has no file/.test(e.message)));
    assert.ok(run([vote251], [bill([])]).errors.some((e) => e.check === 5 && /does not list/.test(e.message)));
    assert.ok(run([], [bill(["119-s-2-1"])]).errors.some((e) => e.check === 5 && /no file/.test(e.message)));
    const uc: UnrecordedVoteFile = {
      id: "119-s-20250101-sjres197-uc", congress: 119, chamber: "senate", kind: "unanimous-consent", date: "2025-01-01",
      actionText: "x", outcome: "passed", memberStatus: "noRecordedObjection", subjects: [{ type: "bill", id: "119-hr-1" }], sources: [], revision: 1,
    };
    assert.ok(run([uc], [bill([uc.id])]).errors.some((e) => e.check === 5 && /does not name/.test(e.message)));
  });

  it("6 and 7: vanished actions and index gaps", () => {
    const r = run([vote251], [bill([vote251.id])], {
      vanishedUnrecorded: [{ voteId: "119-s-20250101-sjres197-uc", subjectId: "119-sjres-197" }],
      indexedRollCalls: new Set([vote251.id, "119-s-2-252"]),
    });
    assert.deepEqual(r.errors.map((e) => [e.check, e.id]), [[6, "119-s-20250101-sjres197-uc"], [7, "119-s-2-252"]]);
    assert.match(formatChecks(r), /2 error\(s\)/);
  });
});
