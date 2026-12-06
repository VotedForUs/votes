/**
 * Senate roll calls from senate.gov.
 *
 * - The vote menu (`vote_menu_{congress}_{session}.xml`) lists every roll call
 *   of a session: number, issue, question, result.
 * - Each vote's XML (`vote_{congress}_{session}_{nnnnn}.xml`) carries the
 *   question, result, counts, subject and every senator's cast by LIS id.
 *
 * Congress.gov has no Senate vote endpoint, so these are the only source.
 */
import { XmlUtils } from "../utils/xml-utils.js";
import { rollCallVoteId, subjectFromCitation, subjectFromSenateDocument } from "../model/ids.js";
import { castCategory, emptyCounts, outcomeOf, partyCode, senateDateToIso } from "../model/normalize.js";
import type { CategoryCounts, RollCallVoteFile, SubjectRef } from "../model/types.js";
import { toArray, type RosterIndex } from "../build/rosters.js";
import { BROWSER_HEADERS, type FetchedSource, type GetOptions, type SourceClient } from "./client.js";

/** One row of a Senate vote menu. */
export interface SenateMenuEntry {
  congress: number;
  session: number;
  voteNumber: number;
  /** e.g. "S.J.Res. 197", "PN1272-16"; for an en-bloc vote, the first matter's issue */
  issue: string;
  /** Every measure the vote decides: one entry, or one per matter of an en-bloc vote */
  issues: string[];
  question: string;
  result: string;
}

/**
 * URL of a session's vote menu.
 *
 * @param congress Congress number
 * @param session Session number
 * @returns URL
 */
export function senateMenuUrl(congress: number, session: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_${congress}_${session}.xml`;
}

/**
 * URL of one vote's XML.
 *
 * @param congress Congress number
 * @param session Session number
 * @param voteNumber Roll-call number
 * @returns URL
 */
export function senateVoteUrl(congress: number, session: number, voteNumber: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${congress}${session}/vote_${congress}_${session}_${String(voteNumber).padStart(5, "0")}.xml`;
}

const text = (v: unknown): string => (v === undefined || v === null ? "" : String(typeof v === "object" && "#text" in (v as object) ? (v as { "#text": unknown })["#text"] : v)).replace(/\s+/g, " ").trim();
const count = (v: unknown): number => Number(text(v)) || 0;

/**
 * Parses a vote menu.
 *
 * @param xml Menu XML
 * @returns Entries, in menu order (newest first)
 */
export function parseSenateMenu(xml: string): SenateMenuEntry[] {
  const doc = XmlUtils.parse<{ vote_summary?: { congress?: unknown; session?: unknown; votes?: { vote?: unknown } } }>(xml);
  const summary = doc.vote_summary;
  if (!summary) throw new Error("Not a Senate vote menu");
  const congress = count(summary.congress);
  const session = count(summary.session);
  return toArray(summary.votes?.vote as Record<string, unknown> | Array<Record<string, unknown>>).map((v) => {
    // En-bloc votes leave issue/question/result empty and list each measure
    // under <en_bloc><matter>.
    const matters = toArray((v.en_bloc as { matter?: unknown } | undefined)?.matter as Record<string, unknown> | Array<Record<string, unknown>>);
    const rows = matters.length ? matters : [v];
    const issues = rows.map((m) => text(m.issue)).filter(Boolean);
    return {
      congress,
      session,
      voteNumber: count(v.vote_number),
      issue: issues[0] ?? "",
      issues,
      question: text(rows[0].question),
      result: text(rows[0].result),
    };
  });
}

/**
 * Whether a menu entry is in scope: a vote tied to at least one measure. The
 * vote XML decides finally (a vote whose XML names no document or amendment
 * gets no file).
 *
 * @param entry Menu entry
 * @returns True when the vote gets a file
 */
export function includeSenateEntry(entry: SenateMenuEntry): boolean {
  return entry.issues.length > 0;
}

/**
 * Fetches a session's vote menu. Menus change daily, so they are always refreshed.
 *
 * @param client Source client
 * @param congress Congress number
 * @param session Session number
 * @returns Entries and provenance; an empty list when the menu does not exist yet
 */
export async function fetchSenateMenu(client: SourceClient, congress: number, session: number): Promise<{ entries: SenateMenuEntry[]; source?: FetchedSource }> {
  try {
    const source = await client.get(senateMenuUrl(congress, session), { refresh: true, headers: BROWSER_HEADERS });
    if (!source.body.includes("<vote_summary")) return { entries: [] };
    return { entries: parseSenateMenu(source.body), source };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { entries: [] };
    throw error;
  }
}

/**
 * Whether a body is a roll-call vote document. senate.gov redirects votes it
 * has not published yet to an HTML page.
 *
 * @param body Response body
 * @returns True for vote XML
 */
export function isSenateVoteXml(body: string): boolean {
  return body.includes("<roll_call_vote");
}

/** Result of building a Senate roll call. */
export interface SenateBuild {
  vote: RollCallVoteFile;
  /** LIS ids on the roll that no roster seat carries (a data error) */
  unresolvedLis: string[];
  /** Party label the record gives each member (bioguide → code), for the party check */
  recordParties: Record<string, string>;
}

/**
 * Builds a roll-call vote file from a vote's XML.
 *
 * @param xml Vote XML
 * @param source Provenance of `xml`
 * @param roster Senate roster index for this Congress (LIS → bioguide)
 * @returns The vote file and any unresolved LIS ids
 */
export function buildSenateRollCall(xml: string, source: FetchedSource["ref"], roster: RosterIndex): SenateBuild {
  const doc = XmlUtils.parse<{ roll_call_vote?: Record<string, unknown> }>(xml);
  const v = doc.roll_call_vote;
  if (!v) throw new Error(`Not a Senate roll-call vote: ${source.url}`);
  const congress = count(v.congress);
  const session = count(v.session);
  const rollNumber = count(v.vote_number);
  // En-bloc votes (e.g. nominations confirmed together) repeat <document> and
  // <amendment> once per measure, so both may be arrays.
  const documents = toArray(v.document as Record<string, unknown> | Array<Record<string, unknown>>);
  const amendments = toArray(v.amendment as Record<string, unknown> | Array<Record<string, unknown>>);

  const subjects: SubjectRef[] = [];
  const add = (s: SubjectRef | null): void => {
    if (s && !subjects.some((x) => x.id === s.id)) subjects.push(s);
  };
  // The amendment comes first, then the measure(s) it amends.
  for (const a of amendments) add(subjectFromCitation(congress, text(a.amendment_number)));
  const amended = subjects.length > 0;
  for (const d of documents) add(subjectFromSenateDocument(congress, text(d.document_type), text(d.document_number)));
  if (amended) for (const a of amendments) add(subjectFromCitation(congress, text(a.amendment_to_document_number)));

  const positions: Record<string, string[]> = {};
  const parties: Record<string, CategoryCounts> = {};
  const unresolvedLis: string[] = [];
  const recordParties: Record<string, string> = {};
  for (const m of toArray((v.members as { member?: unknown } | undefined)?.member as Record<string, unknown> | Array<Record<string, unknown>>)) {
    const lis = text(m.lis_member_id);
    const cast = text(m.vote_cast);
    const bioguide = roster.bioguideForLis(lis);
    if (!bioguide) {
      unresolvedLis.push(lis);
      continue;
    }
    (positions[cast] ??= []).push(bioguide);
    const category = castCategory(cast);
    if (!category) throw new Error(`${source.url}: unknown cast "${cast}"`);
    const party = partyCode(text(m.party));
    recordParties[bioguide] = party;
    (parties[party] ??= emptyCounts())[category]++;
  }
  for (const list of Object.values(positions)) list.sort();

  const c = (v.count ?? {}) as Record<string, unknown>;
  const tie = (v.tie_breaker ?? {}) as Record<string, unknown>;
  const result = text(v.vote_result);
  const vote: RollCallVoteFile = {
    id: rollCallVoteId(congress, "senate", session, rollNumber),
    congress,
    chamber: "senate",
    kind: "roll-call",
    session,
    rollNumber,
    date: senateDateToIso(text(v.vote_date)),
    question: text(v.question) || text(v.vote_question_text),
    questionText: text(v.vote_question_text) || undefined,
    result,
    resultText: text(v.vote_result_text) || undefined,
    outcome: outcomeOf(result),
    majorityRequired: text(v.majority_requirement) || undefined,
    subjects,
    officialCounts: { affirmative: count(c.yeas), negative: count(c.nays), present: count(c.present), notVoting: count(c.absent) },
    officialCountsSource: "senate-count",
    partyCounts: { source: "derived-from-positions", parties },
    positions,
    tieBreaker: text(tie.by_whom) ? { by: text(tie.by_whom), cast: text(tie.tie_breaker_vote) } : null,
    sourceUpdated: text(v.modify_date) ? senateDateToIso(text(v.modify_date)) : undefined,
    sources: [source],
    revision: 1,
  };
  return { vote, unresolvedLis, recordParties };
}

/**
 * Fetches and builds one Senate roll call.
 *
 * @param client Source client
 * @param congress Congress number
 * @param session Session number
 * @param voteNumber Roll-call number
 * @param roster Senate roster index
 * @param options Cache policy (roll calls are immutable; pass `refresh` to re-check a recent one)
 * @returns The build
 * @throws SourceUnavailableError when senate.gov has not published the vote yet
 */
export async function fetchSenateRollCall(
  client: SourceClient,
  congress: number,
  session: number,
  voteNumber: number,
  roster: RosterIndex,
  options: GetOptions = {},
): Promise<SenateBuild> {
  const source = await client.get(senateVoteUrl(congress, session, voteNumber), { ...options, headers: BROWSER_HEADERS, accept: isSenateVoteXml });
  return buildSenateRollCall(source.body, source.ref, roster);
}
