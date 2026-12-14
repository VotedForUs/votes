/**
 * Roll-call vote files from the chambers' records.
 *
 * - Senate: the vote menu (`vote_menu_{congress}_{session}.xml`) lists every
 *   roll call; each vote's XML carries question, result, counts, the measure(s)
 *   and every senator's cast by LIS id. Congress.gov has no Senate vote
 *   endpoint, so these are the only source (fetched by `CongressApi`).
 * - House: Congress.gov `house-vote` list, item (official party totals) and
 *   members (positions), fetched through `AbstractCongressApi`.
 *
 * Builders here are pure: they take the raw parsed records.
 */
import type { HouseRollCallVote, HouseRollCallVoteDetails, HouseVoteMember, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import { XmlUtils } from "../utils/xml-utils.js";
import { partyCode } from "../legislators/normalize.js";
import type { SenateRollCallVoteXml, SenateVoteMenuXml } from "./congress-raw-files.types.js";
import type { CategoryCounts, RollCallVoteFile, SubjectRef } from "./congress-api.types.js";
import { amendmentId, billId, rollCallVoteId, subjectFromCitation, subjectFromSenateDocument } from "./ids.js";
import { castCategory, emptyCounts, outcomeOf, senateDateToIso } from "./vote-normalize.js";

/** One row of a Senate vote menu, normalised. */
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

/** Text of a parsed XML value (numbers, strings, or `{ "#text": … }`), whitespace collapsed. */
const text = (v: unknown): string =>
  (v === undefined || v === null ? "" : String(typeof v === "object" && "#text" in (v as object) ? (v as { "#text": unknown })["#text"] : v)).replace(/\s+/g, " ").trim();
const count = (v: unknown): number => Number(text(v)) || 0;

/**
 * Normalises a parsed vote menu.
 *
 * @param doc Parsed `vote_menu_{congress}_{session}.xml`
 * @returns Entries, in menu order (newest first)
 */
export function parseSenateMenu(doc: SenateVoteMenuXml): SenateMenuEntry[] {
  const summary = doc?.vote_summary;
  if (!summary) throw new Error("Not a Senate vote menu");
  const congress = count(summary.congress);
  const session = count(summary.session);
  return XmlUtils.toArray(summary.votes?.vote).map((v) => {
    // En-bloc votes leave issue/question/result empty and list each measure under <en_bloc><matter>.
    const matters = XmlUtils.toArray(v.en_bloc?.matter);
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
 * Whether every measure a menu entry names is a nomination (`PN…`) or a
 * treaty (`Treaty Doc. …`). `votes-sync` leaves these out unless nominations
 * are included.
 *
 * @param entry Menu entry
 * @returns True for votes on nominations or treaties only
 */
export function nominationsOnly(entry: SenateMenuEntry): boolean {
  return entry.issues.length > 0 && entry.issues.every((issue) => /^(PN\s*\d|Treaty\b)/i.test(issue));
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
  /** LIS ids on the roll that map to no bioguide id (a data error) */
  unresolvedLis: string[];
  /** Party label the record gives each member (bioguide → code), for the party check */
  recordParties: Record<string, string>;
}

/**
 * Builds a roll-call vote file from a parsed Senate vote.
 *
 * @param doc Parsed vote XML
 * @param source Provenance of the XML
 * @param bioguideForLis LIS → bioguide (`Legislators.bioguideIdFromLisMemberId`)
 * @returns The vote file, unresolved LIS ids, and the record's party labels
 */
export function buildSenateRollCall(doc: SenateRollCallVoteXml, source: SourceRef, bioguideForLis: (lis: string) => string | undefined): SenateBuild {
  const v = doc?.roll_call_vote;
  if (!v) throw new Error(`Not a Senate roll-call vote: ${source.url}`);
  const congress = count(v.congress);
  const session = count(v.session);
  const rollNumber = count(v.vote_number);
  // En-bloc votes (e.g. nominations confirmed together) repeat <document> and
  // <amendment> once per measure, so both may be arrays.
  const documents = XmlUtils.toArray(v.document);
  const amendments = XmlUtils.toArray(v.amendment);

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
  for (const m of XmlUtils.toArray(v.members?.member)) {
    const lis = text(m.lis_member_id);
    const cast = text(m.vote_cast);
    const bioguide = bioguideForLis(lis);
    if (!bioguide) {
      unresolvedLis.push(lis);
      continue;
    }
    const category = castCategory(cast);
    if (!category) throw new Error(`${source.url}: unknown cast "${cast}"`);
    (positions[cast] ??= []).push(bioguide);
    const party = partyCode(text(m.party));
    recordParties[bioguide] = party;
    (parties[party] ??= emptyCounts())[category]++;
  }
  for (const list of Object.values(positions)) list.sort();

  const tie = v.tie_breaker;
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
    result,
    outcome: outcomeOf(result),
    subjects,
    officialCounts: { affirmative: count(v.count?.yeas), negative: count(v.count?.nays), present: count(v.count?.present), notVoting: count(v.count?.absent) },
    officialCountsSource: "senate-count",
    partyCounts: { source: "derived-from-positions", parties },
    positions,
    tieBreaker: text(tie?.by_whom) ? { by: text(tie?.by_whom), cast: text(tie?.tie_breaker_vote) } : null,
    sources: [source],
    revision: 1,
  };
  if (text(v.vote_question_text)) vote.questionText = text(v.vote_question_text);
  if (text(v.vote_result_text)) vote.resultText = text(v.vote_result_text);
  if (text(v.majority_requirement)) vote.majorityRequired = text(v.majority_requirement);
  if (text(v.modify_date)) vote.sourceUpdated = senateDateToIso(text(v.modify_date));
  return { vote, unresolvedLis, recordParties };
}

/**
 * Whether a House list row is in scope: tied to a measure and not a quorum call.
 * Quorum calls, Speaker elections, journal votes and adjournments name no
 * legislation or amendment.
 *
 * @param row List row
 * @returns True when the vote gets a file
 */
export function includeHouseRow(row: HouseRollCallVote): boolean {
  if ((row.voteType ?? "").toLowerCase() === "quorum") return false;
  return Boolean(row.legislationType || row.amendmentType);
}

/**
 * Subjects of a House roll call: the amendment first when the vote is on one, then the measure.
 *
 * @param row List row or item
 * @returns Subjects
 */
export function houseSubjects(
  row: Pick<HouseRollCallVoteDetails, "congress" | "legislationType" | "legislationNumber" | "amendmentType" | "amendmentNumber">,
): SubjectRef[] {
  const subjects: SubjectRef[] = [];
  if (row.amendmentType && row.amendmentNumber) {
    subjects.push({ type: "amendment", id: amendmentId(row.congress, row.amendmentType, row.amendmentNumber) });
  }
  if (row.legislationType && row.legislationNumber) {
    subjects.push({ type: "bill", id: billId(row.congress, row.legislationType, row.legislationNumber) });
  }
  return subjects;
}

/**
 * Builds a roll-call vote file from the House item and member list.
 *
 * @param item `houseRollCallVote` from the item endpoint
 * @param members Rows from the members endpoint
 * @param sources Provenance of both responses
 * @returns The vote file
 */
export function buildHouseRollCall(item: HouseRollCallVoteDetails, members: HouseVoteMember[], sources: SourceRef[]): RollCallVoteFile {
  const positions: Record<string, string[]> = {};
  for (const m of members) {
    if (!castCategory(m.voteCast)) throw new Error(`House ${item.congress}-${item.sessionNumber}-${item.rollCallNumber}: unknown cast "${m.voteCast}"`);
    (positions[m.voteCast] ??= []).push(m.bioguideID);
  }
  for (const list of Object.values(positions)) list.sort();

  const official = emptyCounts();
  const parties: Record<string, CategoryCounts> = {};
  for (const p of item.votePartyTotal ?? []) {
    const code = partyCode(p.party?.type ?? p.voteParty ?? p.party?.name ?? "");
    const counts: CategoryCounts = {
      affirmative: p.yeaTotal ?? 0,
      negative: p.nayTotal ?? 0,
      present: p.presentTotal ?? 0,
      notVoting: p.notVotingTotal ?? 0,
    };
    parties[code] = counts;
    for (const k of Object.keys(official) as Array<keyof CategoryCounts>) official[k] += counts[k];
  }

  const vote: RollCallVoteFile = {
    id: rollCallVoteId(item.congress, "house", item.sessionNumber, item.rollCallNumber),
    congress: item.congress,
    chamber: "house",
    kind: "roll-call",
    session: item.sessionNumber,
    rollNumber: item.rollCallNumber,
    date: item.startDate ?? "",
    question: item.voteQuestion ?? "",
    result: item.result ?? "",
    outcome: outcomeOf(item.result ?? ""),
    voteType: item.voteType,
    subjects: houseSubjects(item),
    officialCounts: official,
    officialCountsSource: "house-vote-party-total",
    partyCounts: { source: "official", parties },
    positions,
    sourceUpdated: item.updateDate,
    sources,
    revision: 1,
  };
  if (item.amendmentAuthor) vote.amendmentAuthor = item.amendmentAuthor;
  return vote;
}

/**
 * Party label the record gives each House member, for the party check.
 *
 * @param members Member rows
 * @returns bioguide → party code
 */
export function houseRecordParties(members: HouseVoteMember[]): Record<string, string> {
  return Object.fromEntries(members.filter((m) => m.voteParty).map((m) => [m.bioguideID, partyCode(m.voteParty)]));
}
