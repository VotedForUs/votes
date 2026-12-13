/**
 * `vfu votes-sync`: the vote-first data update.
 *
 * Each run, for every Congress in play (a `CongressApi` per Congress):
 *
 * 1. Rosters from `Legislators` (congress-legislators YAML + senate.gov member data).
 * 2. Roll calls from the chamber indexes (House `house-vote` list, Senate vote
 *    menus). A roll call without a file is fetched; a House row whose
 *    `updateDate` moved, or a Senate vote from the last few days, is re-fetched
 *    as a possible correction.
 * 3. Subjects: those named by new or corrected roll calls, plus bills,
 *    nominations and treaties Congress.gov reports changed since the last run
 *    (all of them on the first run). Their actions give voice and unanimous-
 *    consent votes and the merged timeline; subjects with at least one vote get a file.
 *    A roll call an amendment's actions cite is linked to that amendment when its
 *    record leaves the amendment out (`linkAmendment`).
 * 4. Legislators: one file per member seated in any roster.
 * 5. The checks. A failed check stops the run before anything is written.
 *
 * File layout: `votes-store.ts`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { CongressApi } from "../congress/congress-api.js";
import { congressDateRange } from "../legislators/normalize.js";
import { RosterIndex } from "../legislators/roster.js";
import type { RosterFile } from "../legislators/legislators.types.js";
import type { RollCallVoteFile, SubjectFile, UnrecordedVoteFile } from "../congress/congress-api.types.js";
import { subjectTypeOfId } from "../congress/ids.js";
import { buildTimeline, detectUnrecordedVotes, rollCallIdsOf } from "../congress/actions.js";
import { buildSubjectFile, sortVoteIds, voteMetaOf, type VoteMeta } from "../congress/subjects.js";
import { includeHouseRow, includeSenateEntry } from "../congress/roll-calls.js";
import { formatChecks, runChecks, type CheckResult } from "../congress/checks.js";
import { XmlUnavailableError, XmlUtils } from "../utils/xml-utils.js";
import { YamlUtils } from "../utils/yaml-utils.js";
import { keepLinkedAmendments, linkAmendment, loadCongress, mergeVote, subjectPath, votePath, writeIfChanged } from "./votes-store.js";

const ONE_DAY = 24 * 3600 * 1000;

/** Options for {@link votesSync}. */
export interface VotesSyncOptions {
  /** The site's `src/data/` */
  outDir: string;
  /** Congress.gov and senate.gov cache, and the sync state */
  cacheDir: string;
  /** Congresses to process; default: the current one, plus the previous one for 90 days after a changeover */
  congresses?: number[];
  /** YYYY-MM-DD; default today (UTC) */
  today?: string;
  /**
   * Small real runs: at most this many new roll calls per chamber per Congress,
   * and only the subjects those roll calls name (no "changed on Congress.gov"
   * listing). A limited run does not count as the last run, so the next full
   * run still lists every subject changed since the last full one.
   */
  limit?: number;
  /** Re-fetch Senate votes this many days old or newer (default 14) */
  senateRecheckDays?: number;
  /** Skip legislator files */
  skipLegislators?: boolean;
  /** Write even when checks fail */
  allowFailures?: boolean;
  /** Progress messages */
  log?: (message: string) => void;
  /** Tests: Congress.gov fetch and the YAML/XML downloaders */
  fetchFunction?: typeof fetch;
  yamlUtils?: typeof YamlUtils;
  xmlUtils?: typeof XmlUtils;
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

/** Sync state kept in the cache directory: per Congress, the start time of the last successful run. */
interface SyncState {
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
  const ninety = new Date(`${congressDateRange(current).start}T00:00:00Z`);
  ninety.setUTCDate(ninety.getUTCDate() + 90);
  return today < ninety.toISOString().slice(0, 10) ? [current - 1, current] : [current];
}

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
  const congressCache = path.join(options.cacheDir, "congress");
  const apiFor = (congress: number) =>
    new CongressApi(congress, options.fetchFunction ?? fetch, congressCache, options.yamlUtils ?? YamlUtils, fs, options.xmlUtils ?? XmlUtils);
  const statePath = path.join(options.cacheDir, "votes-sync-state.json");
  const state: SyncState = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { lastRun: {} };

  const congresses = options.congresses ?? congressesInPlay(await apiFor(congressDateRangeToCongress(today)).getCurrentCongressNumber(), today);
  log(`Congresses: ${congresses.join(", ")}`);

  const report: VotesSyncReport = { congresses, added: [], corrected: [], subjectsWritten: [], legislatorsWritten: 0, checks: { errors: [], warnings: [] }, written: false, requests: 0 };
  const pendingWrites: Array<{ file: string; value: unknown }> = [];
  const rosterIndexes = new Map<string, RosterIndex>();
  const seated = new Set<string>();
  let legislatorApi: CongressApi | undefined;

  for (const congress of congresses) {
    const api = apiFor(congress);
    await api.initialize();
    legislatorApi = api;
    const { votes, subjects } = loadCongress(options.outDir, congress);

    // 1. Rosters
    for (const chamber of ["house", "senate"] as const) {
      const roster: RosterFile = await api.getRoster(chamber);
      rosterIndexes.set(`${congress}-${chamber}`, new RosterIndex(roster));
      for (const s of roster.seats) seated.add(s.bioguide);
      pendingWrites.push({ file: path.join(options.outDir, String(congress), "rosters", `${chamber}.json`), value: roster });
    }

    const recordParties = new Map<string, Record<string, string>>();
    const unresolvedLis = new Map<string, string[]>();
    const indexed = new Set<string>();
    const changedSubjects = new Set<string>();
    const accept = (built: RollCallVoteFile, parties: Record<string, string>) => {
      const previous = votes.get(built.id) as RollCallVoteFile | undefined;
      const { vote, corrected } = mergeVote(keepLinkedAmendments(built, previous), previous);
      votes.set(vote.id, vote);
      recordParties.set(vote.id, parties);
      if (!previous) report.added.push(vote.id);
      if (corrected) report.corrected.push(vote.id);
      if (!previous || corrected) for (const s of vote.subjects) changedSubjects.add(s.id);
    };

    // 2a. Senate
    const recheckFrom = new Date(`${today}T00:00:00Z`);
    recheckFrom.setUTCDate(recheckFrom.getUTCDate() - (options.senateRecheckDays ?? 14));
    const recheckDay = recheckFrom.toISOString().slice(0, 10);
    let fetched = 0;
    for (const session of [1, 2]) {
      const { entries } = await api.getSenateVoteMenu(session);
      for (const entry of [...entries].reverse()) {
        if (!includeSenateEntry(entry)) continue;
        const id = `${congress}-s-${session}-${entry.voteNumber}`;
        const previous = votes.get(id);
        const recheck = previous?.kind === "roll-call" && previous.date.slice(0, 10) >= recheckDay;
        if (previous && !recheck) {
          indexed.add(id);
          continue;
        }
        if (!previous && options.limit !== undefined && fetched >= options.limit) continue;
        try {
          const built = await api.getSenateRollCall(session, entry.voteNumber, { refresh: recheck });
          fetched++;
          if (built.vote.subjects.length === 0) continue; // names no measure: out of scope
          indexed.add(id);
          if (built.unresolvedLis.length) unresolvedLis.set(id, built.unresolvedLis);
          accept(built.vote, built.recordParties);
        } catch (error) {
          if (!(error instanceof XmlUnavailableError)) throw error;
          report.checks.warnings.push({ check: 7, id, message: "senate.gov has not published this vote yet" });
        }
      }
    }
    log(`${congress} Senate: ${fetched} roll calls fetched`);

    // 2b. House
    fetched = 0;
    for (const session of [1, 2]) {
      const rows = await api.getHouseVoteList(session);
      for (const row of [...rows].sort((a, b) => a.rollCallNumber - b.rollCallNumber)) {
        if (!includeHouseRow(row)) continue;
        const id = `${congress}-h-${session}-${row.rollCallNumber}`;
        const previous = votes.get(id) as RollCallVoteFile | undefined;
        const corrected = Boolean(previous && row.updateDate && previous.sourceUpdated !== row.updateDate);
        if (previous && !corrected) {
          indexed.add(id);
          continue;
        }
        if (!previous && options.limit !== undefined && fetched >= options.limit) continue;
        const built = await api.getHouseRollCall(session, row.rollCallNumber, { refresh: corrected });
        fetched++;
        indexed.add(id);
        accept(built.vote, built.recordParties);
      }
    }
    log(`${congress} House: ${fetched} roll calls fetched`);

    // 3. Subjects
    const since = state.lastRun[String(congress)];
    if (options.limit === undefined) {
      for (const kind of ["bill", "nomination", "treaty"] as const) {
        const listed = await api.listChangedSubjects(kind, since);
        for (const ref of listed) changedSubjects.add(ref.id);
        log(`${congress} ${kind}s ${since ? `changed since ${since}` : "listed"}: ${listed.length}`);
      }
    } else {
      log(`${congress} limited run: only subjects named by the roll calls fetched`);
    }
    const rollCallsBySubject = new Map<string, Set<string>>();
    for (const v of votes.values()) {
      if (v.kind !== "roll-call") continue;
      for (const s of v.subjects) (rollCallsBySubject.get(s.id) ?? rollCallsBySubject.set(s.id, new Set()).get(s.id)!).add(v.id);
    }
    // Every subject a roll call names needs a file
    for (const id of rollCallsBySubject.keys()) if (!subjects.has(id)) changedSubjects.add(id);

    const vanished: Array<{ voteId: string; subjectId: string }> = [];
    let subjectCount = 0;
    for (const subjectId of [...changedSubjects].sort()) {
      const ref = { type: subjectTypeOfId(subjectId), id: subjectId };
      const cache = since ? { refresh: true } : { maxAgeMs: ONE_DAY };
      const acts = await api.getSubjectActions(ref, cache);
      const detection = detectUnrecordedVotes(acts.actions, congress, ref, acts.sources[0]);
      const actionRollCalls = acts.actions.flatMap((a) => rollCallIdsOf(a, congress)).filter((id) => votes.has(id));
      // An amendment's actions cite a roll call its Senate record does not name: name it there too (check 5)
      if (ref.type === "amendment") {
        for (const id of actionRollCalls) {
          const v = votes.get(id);
          if (v?.kind === "roll-call") votes.set(id, linkAmendment(v, ref));
        }
      }
      for (const u of detection.unattributed) report.checks.warnings.push({ check: 6, id: subjectId, message: `vote-like action with no chamber: "${u.text}"` });

      // Voice / UC votes on file that this subject's actions no longer show (check 6); kept, never deleted
      const found = new Set(detection.votes.map((v) => v.id));
      const gone = [...votes.values()].filter((v) => v.kind !== "roll-call" && v.subjects.at(-1)?.id === subjectId && !found.has(v.id)).map((v) => v.id);
      for (const voteId of gone) vanished.push({ voteId, subjectId });
      for (const u of detection.votes) {
        const previous = votes.get(u.id) as UnrecordedVoteFile | undefined;
        const { vote, corrected } = mergeVote(u, previous);
        votes.set(vote.id, vote);
        if (!previous) report.added.push(vote.id);
        if (corrected) report.corrected.push(vote.id);
      }

      const ids = new Set<string>([...(rollCallsBySubject.get(subjectId) ?? []), ...found, ...actionRollCalls, ...gone]);
      if (ids.size === 0 && !subjects.has(subjectId)) continue;

      const raw = await api.getSubject(ref, cache, acts);
      const meta = new Map<string, VoteMeta>();
      for (const id of ids) {
        const v = votes.get(id);
        if (v) meta.set(id, voteMetaOf(v));
      }
      const file: SubjectFile = buildSubjectFile(raw, buildTimeline(acts.actions, congress, detection.byAction), sortVoteIds(ids, meta), meta);
      subjects.set(subjectId, file);
      report.subjectsWritten.push(subjectId);
      if (++subjectCount % 250 === 0) log(`${congress} subjects: ${subjectCount} built (${api.getApiCallCount()} Congress.gov calls so far)`);
    }
    log(`${congress} subjects: ${subjectCount} built`);

    const result = runChecks({ votes, subjects, rosters: rosterIndexes, recordParties, unresolvedLis, vanishedUnrecorded: vanished, indexedRollCalls: indexed });
    report.checks.errors.push(...result.errors);
    report.checks.warnings.push(...result.warnings);
    report.requests += api.getApiCallCount();
    for (const v of votes.values()) pendingWrites.push({ file: votePath(options.outDir, v), value: v });
    for (const s of subjects.values()) pendingWrites.push({ file: subjectPath(options.outDir, congress, subjectTypeOfId(s.id), s.id), value: s });
  }

  // 4. Legislators
  if (!options.skipLegislators && legislatorApi) {
    const legislatorsDir = path.join(options.outDir, "legislators");
    for (const bioguide of [...seated].sort()) {
      const file = await legislatorApi.getLegislatorFile(bioguide, { today, legislatorsDir });
      if (file) pendingWrites.push({ file: path.join(legislatorsDir, `${bioguide}.json`), value: file });
    }
  }

  log(formatChecks(report.checks));
  if (report.checks.errors.length && !options.allowFailures) return report;

  for (const w of pendingWrites) {
    if (writeIfChanged(w.file, w.value) && w.file.includes(`${path.sep}legislators${path.sep}`)) report.legislatorsWritten++;
  }
  if (options.limit === undefined) {
    for (const c of congresses) state.lastRun[String(c)] = runStarted;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  }
  report.written = true;
  return report;
}

/**
 * The Congress sitting on a date (from the January 3 handover), used only to
 * construct the API client that asks Congress.gov for the current Congress.
 *
 * @param day YYYY-MM-DD
 * @returns Congress number
 */
function congressDateRangeToCongress(day: string): number {
  const year = Number(day.slice(0, 4));
  const startedThisYear = day.slice(5) >= "01-03";
  const y = startedThisYear ? year : year - 1;
  return Math.floor((y - 1789) / 2) + 1;
}

/** Parsed command-line options. */
export interface VotesSyncCliOptions {
  output?: string;
  cache?: string;
  congress?: string;
  limit?: string;
  summary?: string;
  legislators?: boolean;
  allowFailures?: boolean;
}

/**
 * Markdown summary of a run, for the data PR body. It lists what changed and
 * links each vote to its official source; it never characterises a vote.
 *
 * @param report Run report
 * @param sourceOf Vote id → first source URL
 * @returns Markdown
 */
export function summaryMarkdown(report: VotesSyncReport, sourceOf: (id: string) => string | undefined = () => undefined): string {
  const list = (ids: string[]) => ids.slice(0, 200).map((id) => {
    const url = sourceOf(id);
    return url ? `- [\`${id}\`](${url})` : `- \`${id}\``;
  }).concat(ids.length > 200 ? [`- … ${ids.length - 200} more`] : []);
  return [
    `## Vote data update (${report.congresses.join(", ")})`,
    "",
    `- Votes added: ${report.added.length}`,
    `- Votes corrected at the source: ${report.corrected.length}`,
    `- Subjects rebuilt: ${report.subjectsWritten.length}`,
    `- Legislator files changed: ${report.legislatorsWritten}`,
    `- Requests: ${report.requests}`,
    "",
    ...(report.corrected.length ? ["### Corrected", ...list(report.corrected), ""] : []),
    ...(report.added.length ? ["### Added", ...list(report.added), ""] : []),
    "### Checks",
    "```",
    formatChecks(report.checks),
    "```",
  ].join("\n");
}

/**
 * Runs `votes-sync` from parsed options.
 *
 * @param options CLI options
 * @returns Process exit code (1 when checks failed or the run errored)
 */
export async function runVotesSyncCommand(options: VotesSyncCliOptions): Promise<number> {
  if (!process.env.CONGRESS_API_KEY) {
    console.error("CONGRESS_API_KEY is not set");
    return 1;
  }
  const congresses = options.congress ? options.congress.split(",").map((c) => Number(c.trim())) : undefined;
  if (congresses?.some((c) => !Number.isInteger(c) || c < 1)) {
    console.error("--congress must be a number or comma-separated numbers");
    return 1;
  }
  const limit = options.limit !== undefined ? Number(options.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    console.error("--limit must be a whole number");
    return 1;
  }
  const outDir = path.resolve(options.output ?? path.join("src", "data"));
  const cacheDir = path.resolve(options.cache ?? ".cache");
  const report = await votesSync({
    outDir,
    cacheDir,
    congresses,
    limit,
    skipLegislators: options.legislators === false,
    allowFailures: options.allowFailures,
    log: (m) => console.log(m),
  });
  if (options.summary) {
    const sourceOf = (id: string): string | undefined => {
      const file = path.join(outDir, id.split("-")[0], "votes", `${id}.json`);
      if (!fs.existsSync(file)) return undefined;
      const sources = (JSON.parse(fs.readFileSync(file, "utf8")) as { sources?: Array<{ url: string }> }).sources;
      return sources?.[0]?.url;
    };
    fs.mkdirSync(path.dirname(path.resolve(options.summary)), { recursive: true });
    fs.writeFileSync(options.summary, summaryMarkdown(report, sourceOf));
  }
  if (!report.written) {
    console.error("Checks failed; nothing was written.");
    return 1;
  }
  return 0;
}
