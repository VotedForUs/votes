/**
 * The checks that run on every data update. A failed check stops the update
 * and names the vote or subject; nothing is dropped silently.
 *
 * | # | Check | Fatal |
 * |---|-------|-------|
 * | 1 | A roll call's positions have exactly the official counts, per category | yes |
 * | 2 | No member appears in two cast arrays | yes |
 * | 3 | Every member in a roll call is seated in that chamber's roster on its date | yes, except a seat that ended the day before (reported) |
 * | 4 | The record's party label for each member matches the roster's party that day | no (reported) |
 * | 5 | Every subject id and vote id resolves to a file, and references agree both ways | yes |
 * | 6 | Every voice or UC vote's action still appears in its subject's actions | yes |
 * | 7 | Every roll call in the chamber indexes has a file (quorum and Speaker votes excepted) | yes |
 */
import type { RosterIndex } from "../legislators/roster.js";
import type { CategoryCounts, RollCallVoteFile, SubjectFile, VoteFile } from "./congress-api.types.js";
import { castCategory, emptyCounts } from "./vote-normalize.js";

/** One failed check. */
export interface CheckIssue {
  check: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** Vote or subject id */
  id: string;
  message: string;
}

/** Everything the checks look at. */
export interface CheckInput {
  votes: Map<string, VoteFile>;
  subjects: Map<string, SubjectFile>;
  /** Roster index per `{congress}-{chamber}` */
  rosters: Map<string, RosterIndex>;
  /** Party labels from the record, per vote built this run (check 4) */
  recordParties?: Map<string, Record<string, string>>;
  /** Unresolved LIS ids per Senate vote built this run (check 1) */
  unresolvedLis?: Map<string, string[]>;
  /** Voice / UC votes on file whose action is gone from a re-fetched subject (check 6) */
  vanishedUnrecorded?: Array<{ voteId: string; subjectId: string }>;
  /** Roll-call ids the chamber indexes list and that are in scope (check 7) */
  indexedRollCalls?: Set<string>;
}

/** Result of a check run. */
export interface CheckResult {
  errors: CheckIssue[];
  warnings: CheckIssue[];
}

/**
 * Category counts of a roll call's positions.
 *
 * @param vote Roll call
 * @returns Counts
 */
export function countPositions(vote: RollCallVoteFile): CategoryCounts {
  const counts = emptyCounts();
  for (const [cast, ids] of Object.entries(vote.positions)) {
    const category = castCategory(cast);
    if (category) counts[category] += ids.length;
  }
  return counts;
}

/**
 * The day before a date.
 *
 * @param date YYYY-MM-DD, or an ISO timestamp
 * @returns YYYY-MM-DD
 */
function dayBefore(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Runs every check.
 *
 * @param input Files and run facts
 * @returns Errors (fatal) and warnings
 */
export function runChecks(input: CheckInput): CheckResult {
  const errors: CheckIssue[] = [];
  const warnings: CheckIssue[] = [];

  for (const vote of input.votes.values()) {
    if (vote.kind !== "roll-call") continue;
    // 1
    const counted = countPositions(vote);
    for (const k of Object.keys(counted) as Array<keyof CategoryCounts>) {
      if (counted[k] !== vote.officialCounts[k]) {
        errors.push({ check: 1, id: vote.id, message: `${k}: ${counted[k]} positions, official count ${vote.officialCounts[k]}` });
      }
    }
    const lis = input.unresolvedLis?.get(vote.id) ?? [];
    if (lis.length) errors.push({ check: 1, id: vote.id, message: `LIS ids with no roster seat: ${lis.join(", ")}` });
    // 2
    const seen = new Map<string, string>();
    for (const [cast, ids] of Object.entries(vote.positions)) {
      for (const id of ids) {
        const other = seen.get(id);
        if (other) errors.push({ check: 2, id: vote.id, message: `${id} is in both "${other}" and "${cast}"` });
        seen.set(id, cast);
      }
    }
    // 3 and 4
    const roster = input.rosters.get(`${vote.congress}-${vote.chamber}`);
    if (!roster) {
      errors.push({ check: 3, id: vote.id, message: `no ${vote.chamber} roster for the ${vote.congress}th Congress` });
      continue;
    }
    const parties = input.recordParties?.get(vote.id) ?? {};
    for (const id of seen.keys()) {
      let seat = roster.seatOn(id, vote.date);
      if (!seat) {
        // The chamber's roll call is the record. A member who left office that day (a death, a
        // resignation) is still on it, while congress-legislators may end the term the day before.
        seat = roster.seatOn(id, dayBefore(vote.date));
        if (!seat) {
          errors.push({ check: 3, id: vote.id, message: `${id} is not seated in the ${vote.chamber} on ${vote.date.slice(0, 10)}` });
          continue;
        }
        warnings.push({ check: 3, id: vote.id, message: `${id} is on the roll call, but the roster's seat ended ${seat.end}` });
      }
      const label = parties[id];
      if (label && label !== seat.party) {
        warnings.push({ check: 4, id: vote.id, message: `${id}: record says ${label}, roster says ${seat.party}` });
      }
    }
  }

  // 5
  for (const vote of input.votes.values()) {
    for (const s of vote.subjects) {
      const subject = input.subjects.get(s.id);
      if (!subject) errors.push({ check: 5, id: vote.id, message: `subject ${s.id} has no file` });
      else if (!subject.voteIds.includes(vote.id)) errors.push({ check: 5, id: vote.id, message: `subject ${s.id} does not list this vote` });
    }
  }
  for (const subject of input.subjects.values()) {
    for (const id of subject.voteIds) {
      const vote = input.votes.get(id);
      if (!vote) errors.push({ check: 5, id: subject.id, message: `vote ${id} has no file` });
      else if (!vote.subjects.some((s) => s.id === subject.id)) errors.push({ check: 5, id: subject.id, message: `vote ${id} does not name this subject` });
    }
  }

  // 6
  for (const v of input.vanishedUnrecorded ?? []) {
    errors.push({ check: 6, id: v.voteId, message: `its action is no longer in ${v.subjectId}'s actions` });
  }

  // 7
  for (const id of input.indexedRollCalls ?? []) {
    if (!input.votes.has(id)) errors.push({ check: 7, id, message: "listed by the chamber index but has no file" });
  }

  return { errors, warnings };
}

/**
 * Plain-text summary of a check run, for logs and the data PR.
 *
 * @param result Check result
 * @param limit Issues shown per list
 * @returns Text
 */
export function formatChecks(result: CheckResult, limit = 50): string {
  const line = (i: CheckIssue) => `- check ${i.check} · ${i.id}: ${i.message}`;
  const parts = [`Checks: ${result.errors.length} error(s), ${result.warnings.length} warning(s).`];
  if (result.errors.length) parts.push("Errors:", ...result.errors.slice(0, limit).map(line), ...(result.errors.length > limit ? [`- … ${result.errors.length - limit} more`] : []));
  if (result.warnings.length) parts.push("Warnings:", ...result.warnings.slice(0, limit).map(line), ...(result.warnings.length > limit ? [`- … ${result.warnings.length - limit} more`] : []));
  return parts.join("\n");
}
