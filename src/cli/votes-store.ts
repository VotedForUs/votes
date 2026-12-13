/**
 * The data files on disk.
 *
 * Layout under the output directory (the site's `src/data/`):
 *
 *     {congress}/votes/{voteId}.json
 *     {congress}/bills/{billId}.json
 *     {congress}/amendments/{amendmentId}.json
 *     {congress}/nominations/{nominationId}.json
 *     {congress}/treaties/{treatyId}.json
 *     {congress}/rosters/{house|senate}.json
 *     legislators/{bioguide}.json
 *     legislators/portraits/{bioguide}.jpg
 *
 * Files are written only when their content changes. A re-fetch that returns
 * the same document (same URL and checksum) does not rewrite a file just
 * because the retrieval time moved.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { RollCallVoteFile, SubjectFile, SubjectRef, SubjectType, VoteFile } from "../congress/congress-api.types.js";

/** Directory of each subject type. */
export const SUBJECT_DIRS: Record<SubjectType, string> = {
  bill: "bills",
  amendment: "amendments",
  nomination: "nominations",
  treaty: "treaties",
};

/**
 * Stable JSON: two-space indent, trailing newline, keys in the order built.
 *
 * @param value Any JSON value
 * @returns Text
 */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Reads every JSON file in a directory.
 *
 * @param dir Directory
 * @returns Parsed files, keyed by file name without `.json`
 */
export function readJsonDir<T>(dir: string): Map<string, T> {
  const out = new Map<string, T>();
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    out.set(name.slice(0, -5), JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as T);
  }
  return out;
}

/**
 * Loads a Congress's vote and subject files.
 *
 * @param outDir Output directory
 * @param congress Congress number
 * @returns Votes and subjects by id
 */
export function loadCongress(outDir: string, congress: number): { votes: Map<string, VoteFile>; subjects: Map<string, SubjectFile> } {
  const base = path.join(outDir, String(congress));
  const votes = readJsonDir<VoteFile>(path.join(base, "votes"));
  const subjects = new Map<string, SubjectFile>();
  for (const dir of Object.values(SUBJECT_DIRS)) for (const [id, file] of readJsonDir<SubjectFile>(path.join(base, dir))) subjects.set(id, file);
  return { votes, subjects };
}

/**
 * Copies retrieval times from the previous file onto sources that did not
 * change (same URL and checksum), so an unchanged document never rewrites a file.
 *
 * @param next New sources
 * @param previous Previous sources
 * @returns Sources with stable retrieval times
 */
export function keepRetrievalTimes(next: SourceRef[], previous: SourceRef[] | undefined): SourceRef[] {
  if (!previous) return next;
  const old = new Map(previous.map((s) => [`${s.url}|${s.sha256}`, s.retrieved]));
  return next.map((s) => {
    const retrieved = old.get(`${s.url}|${s.sha256}`);
    return retrieved ? { ...s, retrieved } : s;
  });
}

/**
 * Names an amendment on a roll call that the amendment's own actions cite.
 *
 * The Senate's vote XML sometimes leaves `<amendment_number>` blank on a vote
 * about an amendment (cloture on one, a point of order against one), so the
 * vote names only the measure. Congress.gov's actions for the amendment still
 * cite the roll call. The amendment goes first, as on votes whose record names it.
 *
 * @param vote Roll call
 * @param amendment Amendment whose actions cite it
 * @returns The vote naming the amendment; the same object when it already does
 */
export function linkAmendment(vote: RollCallVoteFile, amendment: SubjectRef): RollCallVoteFile {
  if (vote.subjects.some((s) => s.id === amendment.id)) return vote;
  return { ...vote, subjects: [amendment, ...vote.subjects] };
}

/**
 * Keeps the amendments a roll call on file was linked to ({@link linkAmendment})
 * when a re-fetch of its record still names no amendment, so re-checking a
 * recent Senate vote does not read the link as a correction.
 *
 * @param next Freshly built roll call
 * @param previous Roll call on file
 * @returns `next`, with the previous amendments first when it names none
 */
export function keepLinkedAmendments(next: RollCallVoteFile, previous: VoteFile | undefined): RollCallVoteFile {
  if (!previous || next.subjects.some((s) => s.type === "amendment")) return next;
  const linked = previous.subjects.filter((s) => s.type === "amendment");
  return linked.length ? { ...next, subjects: [...linked, ...next.subjects] } : next;
}

/**
 * Merges a freshly built vote with the one on file.
 *
 * - No previous file: the new vote, revision 1.
 * - Same content: the previous file, untouched.
 * - Different content: the new vote with `revision` one higher (a correction).
 *
 * @param next Freshly built vote
 * @param previous Vote on file
 * @returns The vote to keep and whether it is a correction
 */
export function mergeVote<T extends VoteFile>(next: T, previous: T | undefined): { vote: T; corrected: boolean } {
  if (!previous) return { vote: { ...next, revision: 1 }, corrected: false };
  const candidate = { ...next, sources: keepRetrievalTimes(next.sources, previous.sources), revision: previous.revision };
  if (stableJson(candidate) === stableJson(previous)) return { vote: previous, corrected: false };
  return { vote: { ...candidate, revision: previous.revision + 1 }, corrected: true };
}

/**
 * Writes a file when its content differs from what is on disk.
 *
 * @param file Path
 * @param value JSON value
 * @returns True when written
 */
export function writeIfChanged(file: string, value: unknown): boolean {
  const text = stableJson(value);
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
}

/**
 * Path of a vote file.
 *
 * @param outDir Output directory
 * @param vote Vote
 * @returns Path
 */
export function votePath(outDir: string, vote: Pick<VoteFile, "congress" | "id">): string {
  return path.join(outDir, String(vote.congress), "votes", `${vote.id}.json`);
}

/**
 * Path of a subject file.
 *
 * @param outDir Output directory
 * @param congress Congress number
 * @param type Subject type
 * @param id Subject id
 * @returns Path
 */
export function subjectPath(outDir: string, congress: number, type: SubjectType, id: string): string {
  return path.join(outDir, String(congress), SUBJECT_DIRS[type], `${id}.json`);
}
