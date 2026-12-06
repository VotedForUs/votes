import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { generate } from "ts-to-zod";
import type { z } from "zod";
import { fixtureJson, fixtureLegislators, fixtureSenateMembers, fixtureText } from "../test-utils/fixtures.js";
import { buildRoster, RosterIndex } from "../build/rosters.js";
import { buildSenateRollCall } from "../sources/senate.js";
import { buildHouseRollCall, type HouseVoteItem, type HouseVoteMemberRow } from "../sources/house.js";
import { buildLegislatorFile, type RawMember } from "../build/legislators.js";
import type { BillFile, LegislatorFile, RosterFile, SubjectFile, VoteFile } from "./types.js";
import { billFileSchema, legislatorFileSchema, rosterFileSchema, subjectFileSchema, voteFileSchema } from "./types.zod.js";

/** Compile-time: the schemas infer exactly the hand-written types. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const typeChecks: [
  Same<z.infer<typeof voteFileSchema>, VoteFile>,
  Same<z.infer<typeof subjectFileSchema>, SubjectFile>,
  Same<z.infer<typeof rosterFileSchema>, RosterFile>,
  Same<z.infer<typeof legislatorFileSchema>, LegislatorFile>,
  Same<z.infer<typeof billFileSchema>, BillFile>,
] = [true, true, true, true, true];

describe("types.zod.ts", () => {
  it("is what ts-to-zod generates from types.ts (run `npm run build:zod` after changing types.ts)", () => {
    const generated = generate({ sourceText: fs.readFileSync(new URL("./types.ts", import.meta.url), "utf8") }).getZodSchemasFile("./types");
    assert.equal(fs.readFileSync(new URL("./types.zod.ts", import.meta.url), "utf8").trim(), generated.trim());
    assert.ok(typeChecks.every(Boolean));
  });

  it("accepts files built from real responses", () => {
    const senate = buildRoster(119, "senate", fixtureLegislators(), fixtureSenateMembers(), []);
    rosterFileSchema.parse(senate);
    const { vote } = buildSenateRollCall(fixtureText("senate/vote_119_2_00251.xml"), { url: "u", retrieved: "r", sha256: "s" }, new RosterIndex(senate));
    voteFileSchema.parse(vote);
    const item = fixtureJson<{ houseRollCallVote: HouseVoteItem }>("house/house-vote-119-2-123.json").houseRollCallVote;
    const members = fixtureJson<{ houseRollCallVoteMemberVotes: { results: HouseVoteMemberRow[] } }>("house/house-vote-119-2-123-members.json").houseRollCallVoteMemberVotes.results;
    voteFileSchema.parse(buildHouseRollCall(item, members, []));
    const kiley = fixtureLegislators().find((l) => l.id.bioguide === "K000401")!;
    const member = fixtureJson<{ member: RawMember }>("congress/member-K000401.json").member;
    legislatorFileSchema.parse(buildLegislatorFile(kiley, member, { today: "2026-12-06", sources: [] }));
  });

  it("rejects a malformed vote", () => {
    assert.throws(() => voteFileSchema.parse({ id: "x", kind: "roll-call" }));
  });
});
