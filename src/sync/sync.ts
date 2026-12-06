/**
 * `vfu votes-sync`: the vote-first data update.
 *
 * Each run, for every Congress in play:
 *
 * 1. Rosters from congress-legislators YAML and senate.gov member data.
 * 2. Roll calls from the chamber indexes (House `house-vote` list, Senate vote
 *    menus). A roll call without a file is fetched; a House row whose
 *    `updateDate` moved, or a Senate vote from the last few days, is re-fetched
 *    as a possible correction.
 * 3. Subjects: those named by new or corrected roll calls, plus bills,
 *    nominations and treaties Congress.gov reports changed since the last run
 *    (all of them on the first run). Their actions give voice and unanimous-
 *    consent votes and the merged timeline. Subjects with at least one vote get
 *    a file.
 * 4. Legislators: one file per member seated in any roster.
 * 5. The checks. A failed check stops the run before anything is written.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { XmlUtils } from "../utils/xml-utils.js";
import { congressDateRange } from "../model/normalize.js";
import { subjectTypeOfId } from "../model/ids.js";
import type { RollCallVoteFile, RosterFile, SourceRef, SubjectFile, SubjectRef, UnrecordedVoteFile, VoteFile } from "../model/types.js";
import type { RawLegislator, RawSenateMemberData } from "../legislators/legislators-raw-files.types.js";
import { BROWSER_HEADERS, SourceClient, SourceUnavailableError } from "../sources/client.js";
import { fetchSenateMenu, fetchSenateRollCall, includeSenateEntry } from "../sources/senate.js";
import { fetchHouseRollCall, fetchHouseVoteList, includeHouseRow } from "../sources/house.js";
import { buildRoster, RosterIndex } from "../build/rosters.js";
import { buildTimeline, detectUnrecordedVotes, rollCallIdsOf } from "../build/actions.js";
import {
  buildAmendmentFile,
  buildBillFile,
  buildNominationFile,
  buildTreatyFile,
  fetchSubjectActions,
  fetchSubjectDetail,
  listSubjects,
  sortVoteIds,
  type RawSubject,
  type VoteMeta,
} from "../build/subjects.js";
import { buildLegislatorFile, fetchMember } from "../build/legislators.js";
import { formatChecks, runChecks, type CheckResult } from "../checks/checks.js";
import { loadCongress, mergeVote, subjectPath, votePath, writeIfChanged } from "./store.js";

const LEGISLATOR_URLS = {
  current: "https://unitedstates.github.io/congress-legislators/legislators-current.yaml",
  historical: "https://unitedstates.github.io/congress-legislators/legislators-historical.yaml",
  senate: "https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml",
};
const TWELVE_HOURS = 12 * 3600 * 1000;
const ONE_DAY = 24 * 3600 * 1000;

/** Options for {@link votesSync}. */
export interface VotesSyncOptions {
  /** The site's `src/data/` */
  outDir: string;
  /** Source cache and sync state */
  cacheDir: string;
  congressApiKey: string;
  /** Congresses to process; default: the current one, plus the previous one for 90 days after a changeover */
  congresses?: number[];
  /** YYYY-MM-DD; default today (UTC) */
  today?: string;
  /** Most new roll calls to fetch per chamber per Congress (small real runs) */
  limit?: number;
  /** Re-fetch Senate votes this many days old or newer (default 14) */
  senateRecheckDays?: number;
  /** Skip legislator files */
  skipLegislators?: boolean;
  /** Write even when checks fail */
  allowFailures?: boolean;
  /** Progress messages */
  log?: (message: string) => void;
  /** For tests */
  fetch?: typeof fetch;
  minIntervalMs?: Record<string, number>;
}

/** What a run did. */
export interface VotesSyncReport {
  congresses: number[];
  added: string[];
  corrected: string[];
  subjectsWritten: string[];
  legislatorsWritten: number;
  checks: CheckResult;
  /** False when checks failed and nothing was written */
  written: boolean;
  requests: number;
}

/** Sync state kept in the cache directory. */
interface SyncState {
  /** Per Congress: start time of the last successful run */
  lastRun: Record<string, string>;
}

/**
 * Congresses in play on a date.
 *
 * @param current The current Congress (Congress.gov `/congress/current`)
 * @param today YYYY-MM-DD
 * @returns The current Congress, and the previous one for 90 days after it ended
 */
export function congressesInPlay(current: number, today: string): number[] {
  const start = congressDateRange(current).start;
  const ninety = new Date(`${start}T00:00:00Z`);
  ninety.setUTCDate(ninety.getUTCDate() + 90);
  return today < ninety.toISOString().slice(0, 10) ? [current - 1, current] : [current];
}

const voteWhen = (v: VoteFile): string => (v.kind === "roll-call" ? v.date.slice(0, 19) : `${v.date}T${v.time ?? "00:00:00"}`);

/**
 * Runs the vote-first update.
 *
 * @param options Options
 * @returns Report
 */
export async function votesSync(options: VotesSyncOptions): Promise<VotesSyncReport> {
  const log = options.log ?? (() => {});
  const runStarted = new Date().toISOString();
  const today = options.today ?? runStarted.slice(0, 10);
  const client = new SourceClient({
    cacheDir: path.join(options.cacheDir, "sources"),
    congressApiKey: options.congressApiKey,
    fetch: options.fetch,
    minIntervalMs: options.minIntervalMs,
  });
  const statePath = path.join(options.cacheDir, "votes-sync-state.json");
  const state: SyncState = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { lastRun: {} };

  let congresses = options.congresses;
  if (!congresses) {
    const current = await client.congress<{ congress: { number: number } }>("/congress/current", {}, { maxAgeMs: TWELVE_HOURS });
    congresses = congressesInPlay(current.data.congress.number, today);
  }
  log(`Congresses: ${congresses.join(", ")}`);

  // 1. Legislator sources and rosters
  const [cur, hist, cvc] = await Promise.all([
    client.get(LEGISLATOR_URLS.current, { maxAgeMs: TWELVE_HOURS }),
    client.get(LEGISLATOR_URLS.historical, { maxAgeMs: TWELVE_HOURS }),
    client.get(LEGISLATOR_URLS.senate, { maxAgeMs: TWELVE_HOURS, headers: BROWSER_HEADERS }),
  ]);
  const legislators = [...(yaml.load(hist.body) as RawLegislator[]), ...(yaml.load(cur.body) as RawLegislator[])];
  const senateMembers = XmlUtils.parse<RawSenateMemberData>(cvc.body);
  const legislatorSources: SourceRef[] = [hist.ref, cur.ref];

  const report: VotesSyncReport = { congresses, added: [], corrected: [], subjectsWritten: [], legislatorsWritten: 0, checks: { errors: [], warnings: [] }, written: false, requests: 0 };
  const pendingWrites: Array<{ file: string; value: unknown }> = [];
  const rosterIndexes = new Map<string, RosterIndex>();
  const allChecks: CheckResult = { errors: [], warnings: [] };
  const seated = new Set<string>();

  for (const congress of congresses) {
    const { votes, subjects } = loadCongress(options.outDir, congress);
    const rosters: Record<"house" | "senate", RosterFile> = {
      house: buildRoster(congress, "house", legislators, undefined, legislatorSources),
      senate: buildRoster(congress, "senate", legislators, senateMembers, [...legislatorSources, cvc.ref]),
    };
    for (const chamber of ["house", "senate"] as const) {
      rosterIndexes.set(`${congress}-${chamber}`, new RosterIndex(rosters[chamber]));
      for (const s of rosters[chamber].seats) seated.add(s.bioguide);
      pendingWrites.push({ file: path.join(options.outDir, String(congress), "rosters", `${chamber}.json`), value: rosters[chamber] });
    }
    const senateRoster = rosterIndexes.get(`${congress}-senate`)!;

    const recordParties = new Map<string, Record<string, string>>();
    const unresolvedLis = new Map<string, string[]>();
    const indexed = new Set<string>();
    const changedSubjects = new Set<string>();
    const accept = (built: RollCallVoteFile, parties: Record<string, string>) => {
      const previous = votes.get(built.id) as RollCallVoteFile | undefined;
      const { vote, corrected } = mergeVote(built, previous);
      votes.set(vote.id, vote);
      recordParties.set(vote.id, parties);
      if (!previous) report.added.push(vote.id);
      if (corrected) report.corrected.push(vote.id);
      if (!previous || corrected) for (const s of vote.subjects) changedSubjects.add(s.id);
    };

    // 2a. Senate
    const recheckFrom = new Date(`${today}T00:00:00Z`);
    recheckFrom.setUTCDate(recheckFrom.getUTCDate() - (options.senateRecheckDays ?? 14));
    let fetched = 0;
    for (const session of [1, 2]) {
      const { entries } = await fetchSenateMenu(client, congress, session);
      for (const entry of [...entries].reverse()) {
        if (!includeSenateEntry(entry)) continue;
        const id = `${congress}-s-${session}-${entry.voteNumber}`;
        const previous = votes.get(id);
        const recheck = previous?.kind === "roll-call" && previous.date.slice(0, 10) >= recheckFrom.toISOString().slice(0, 10);
        if (previous && !recheck) {
          indexed.add(id);
          continue;
        }
        if (!previous && options.limit !== undefined && fetched >= options.limit) continue;
        try {
          const built = await fetchSenateRollCall(client, congress, session, entry.voteNumber, senateRoster, recheck ? { refresh: true } : {});
          fetched++;
          if (built.vote.subjects.length === 0) continue; // names no measure: out of scope
          indexed.add(id);
          if (built.unresolvedLis.length) unresolvedLis.set(id, built.unresolvedLis);
          accept(built.vote, built.recordParties);
        } catch (error) {
          if (error instanceof SourceUnavailableError) {
            allChecks.warnings.push({ check: 7, id, message: "senate.gov has not published this vote yet" });
            continue;
          }
          throw error;
        }
      }
    }
    log(`${congress} Senate: ${fetched} roll calls fetched`);

    // 2b. House
    fetched = 0;
    for (const session of [1, 2]) {
      const { rows } = await fetchHouseVoteList(client, congress, session);
      for (const row of [...rows].sort((a, b) => a.rollCallNumber - b.rollCallNumber)) {
        if (!includeHouseRow(row)) continue;
        const id = `${congress}-h-${session}-${row.rollCallNumber}`;
        indexed.add(id);
        const previous = votes.get(id) as RollCallVoteFile | undefined;
        const corrected = previous && row.updateDate && previous.sourceUpdated !== row.updateDate;
        if (previous && !corrected) continue;
        if (!previous && options.limit !== undefined && fetched >= options.limit) {
          indexed.delete(id);
          continue;
        }
        const built = await fetchHouseRollCall(client, congress, session, row.rollCallNumber, corrected ? { refresh: true } : {});
        fetched++;
        accept(built.vote, built.recordParties);
      }
    }
    log(`${congress} House: ${fetched} roll calls fetched`);

    // 3. Subjects
    const since = state.lastRun[String(congress)];
    for (const kind of ["bill", "nomination", "treaty"] as const) {
      const listed = await listSubjects(client, congress, kind, since);
      for (const s of listed) changedSubjects.add(s.ref.id);
      log(`${congress} ${kind}s ${since ? `changed since ${since}` : "listed"}: ${listed.length}`);
    }

    const rollCallsBySubject = new Map<string, Set<string>>();
    for (const v of votes.values()) {
      if (v.kind !== "roll-call") continue;
      for (const s of v.subjects) (rollCallsBySubject.get(s.id) ?? rollCallsBySubject.set(s.id, new Set()).get(s.id)!).add(v.id);
    }
    // Every subject a roll call names needs a file; fetch any that has none yet.
    for (const id of rollCallsBySubject.keys()) if (!subjects.has(id)) changedSubjects.add(id);

    const vanished: Array<{ voteId: string; subjectId: string }> = [];
    let subjectCount = 0;
    for (const subjectId of [...changedSubjects].sort()) {
      const ref: SubjectRef = { type: subjectTypeOfId(subjectId), id: subjectId };
      const opts = since ? { refresh: true } : { maxAgeMs: ONE_DAY };
      const { actions, sources: actionSources } = await fetchSubjectActions(client, ref, opts);
      const detection = detectUnrecordedVotes(actions, congress, ref, actionSources[0]);
      const actionRollCalls = actions.flatMap((a) => rollCallIdsOf(a, congress)).filter((id) => votes.has(id));
      for (const u of detection.unattributed) allChecks.warnings.push({ check: 6, id: subjectId, message: `vote-like action with no chamber: "${u.text}"` });

      // Voice / UC votes on file that this subject's actions no longer show (check 6)
      const found = new Set(detection.votes.map((v) => v.id));
      for (const v of votes.values()) {
        if (v.kind !== "roll-call" && v.subjects.at(-1)?.id === subjectId && !found.has(v.id)) vanished.push({ voteId: v.id, subjectId });
      }
      for (const u of detection.votes) {
        const previous = votes.get(u.id) as UnrecordedVoteFile | undefined;
        const { vote, corrected } = mergeVote(u, previous);
        votes.set(vote.id, vote);
        if (!previous) report.added.push(vote.id);
        if (corrected) report.corrected.push(vote.id);
      }

      const ids = new Set<string>([...(rollCallsBySubject.get(subjectId) ?? []), ...detection.votes.map((v) => v.id), ...actionRollCalls]);
      // Keep voice / UC votes on file even if they vanished, so check 6 reports them instead of a dangling reference.
      for (const v of vanished) if (v.subjectId === subjectId) ids.add(v.voteId);
      if (ids.size === 0 && !subjects.has(subjectId)) continue;

      const detail = await fetchSubjectDetail(client, ref, opts);
      const raw: RawSubject = { ref, congress, ...detail, actions, sources: [detail.sources[0], ...actionSources, ...detail.sources.slice(1)] };
      const meta = new Map<string, VoteMeta>();
      for (const id of ids) {
        const v = votes.get(id);
        if (v) meta.set(id, { chamber: v.chamber, when: voteWhen(v) });
      }
      const voteIds = sortVoteIds(ids, meta);
      const timeline = buildTimeline(actions, congress, detection.byAction);
      const file: SubjectFile =
        ref.type === "bill"
          ? buildBillFile(raw, timeline, voteIds, meta)
          : ref.type === "amendment"
            ? buildAmendmentFile(raw, timeline, voteIds)
            : ref.type === "nomination"
              ? buildNominationFile(raw, timeline, voteIds)
              : buildTreatyFile(raw, timeline, voteIds);
      subjects.set(subjectId, file);
      report.subjectsWritten.push(subjectId);
      if (++subjectCount % 250 === 0) log(`${congress} subjects: ${subjectCount} built (${client.requests} requests so far)`);
    }
    log(`${congress} subjects: ${subjectCount} built`);

    // Checks for this Congress
    const result = runChecks({ votes, subjects, rosters: rosterIndexes, recordParties, unresolvedLis, vanishedUnrecorded: vanished, indexedRollCalls: indexed });
    allChecks.errors.push(...result.errors);
    allChecks.warnings.push(...result.warnings);

    for (const v of votes.values()) pendingWrites.push({ file: votePath(options.outDir, v), value: v });
    for (const s of subjects.values()) pendingWrites.push({ file: subjectPath(options.outDir, congress, subjectTypeOfId(s.id), s.id), value: s });
  }

  // 4. Legislators
  if (!options.skipLegislators) {
    const lisFromSenate = new Map<string, string>();
    for (const s of [senateMembers.senators?.senator ?? []].flat()) if (s.bioguideId && s["@_lis_member_id"]) lisFromSenate.set(s.bioguideId, s["@_lis_member_id"]);
    const byId = new Map(legislators.map((l) => [l.id.bioguide, l]));
    for (const bioguide of [...seated].sort()) {
      const leg = byId.get(bioguide);
      if (!leg) continue;
      const portraitRel = `portraits/${bioguide}.jpg`;
      const { member, ref, portrait } = await fetchMember(client, bioguide, path.join(options.outDir, "legislators", portraitRel));
      const file = buildLegislatorFile(leg, member, { today, lisFromSenate, portraitFile: portrait ? portraitRel : null, sources: [...legislatorSources, ...(ref ? [ref] : [])] });
      pendingWrites.push({ file: path.join(options.outDir, "legislators", `${bioguide}.json`), value: file });
    }
  }

  report.checks = allChecks;
  report.requests = client.requests;
  log(formatChecks(allChecks));
  if (allChecks.errors.length && !options.allowFailures) return report;

  for (const w of pendingWrites) {
    const written = writeIfChanged(w.file, w.value);
    if (written && w.file.includes(`${path.sep}legislators${path.sep}`)) report.legislatorsWritten++;
  }
  for (const c of congresses) state.lastRun[String(c)] = runStarted;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  report.written = true;
  return report;
}
