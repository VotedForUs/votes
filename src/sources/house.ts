/**
 * House roll calls from the Congress.gov `house-vote` endpoints.
 *
 * - `/house-vote/{congress}/{session}`: every roll call of a session, with its
 *   legislation or amendment and `updateDate`
 * - `/house-vote/{congress}/{session}/{n}`: question, result and the official
 *   per-party totals (`votePartyTotal`)
 * - `/house-vote/{congress}/{session}/{n}/members`: every member's cast, party
 *   and state at the time of the vote
 */
import { amendmentId, billId, rollCallVoteId } from "../model/ids.js";
import { castCategory, emptyCounts, outcomeOf, partyCode } from "../model/normalize.js";
import type { CategoryCounts, RollCallVoteFile, SourceRef, SubjectRef } from "../model/types.js";
import type { GetOptions, SourceClient } from "./client.js";

/** One row of the House vote list (Congress.gov; note `sessionNumber`). */
export interface HouseVoteListRow {
  congress: number;
  sessionNumber: number;
  rollCallNumber: number;
  identifier?: number;
  voteType?: string;
  result?: string;
  startDate?: string;
  updateDate?: string;
  legislationType?: string;
  legislationNumber?: string;
  amendmentType?: string;
  amendmentNumber?: string;
  amendmentAuthor?: string;
  sourceDataURL?: string;
  url?: string;
}

/** The House vote item. */
export interface HouseVoteItem extends HouseVoteListRow {
  voteQuestion?: string;
  votePartyTotal?: Array<{
    voteParty?: string;
    party?: { name?: string; type?: string };
    yeaTotal?: number;
    nayTotal?: number;
    presentTotal?: number;
    notVotingTotal?: number;
  }>;
}

/** One member on a House roll. */
export interface HouseVoteMemberRow {
  bioguideID: string;
  voteCast: string;
  voteParty?: string;
  voteState?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Whether a list row is in scope: tied to a measure and not a quorum call.
 * Quorum calls, Speaker elections, journal votes and adjournments name no
 * legislation or amendment.
 *
 * @param row List row
 * @returns True when the vote gets a file
 */
export function includeHouseRow(row: HouseVoteListRow): boolean {
  if ((row.voteType ?? "").toLowerCase() === "quorum") return false;
  return Boolean(row.legislationType || row.amendmentType);
}

/**
 * Subjects of a House roll call: the amendment first when the vote is on one,
 * then the measure.
 *
 * @param row List row or item
 * @returns Subjects
 */
export function houseSubjects(row: HouseVoteListRow): SubjectRef[] {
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
 * Fetches a session's vote list. The list changes daily, so it is always refreshed.
 *
 * @param client Source client
 * @param congress Congress number
 * @param session Session number
 * @returns Rows and provenance (empty before the session's first vote)
 */
export async function fetchHouseVoteList(client: SourceClient, congress: number, session: number): Promise<{ rows: HouseVoteListRow[]; refs: SourceRef[] }> {
  try {
    const { items, refs } = await client.congressList<HouseVoteListRow>(`/house-vote/${congress}/${session}`, "houseRollCallVotes", {}, { refresh: true });
    return { rows: items, refs };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { rows: [], refs: [] };
    throw error;
  }
}

/**
 * Builds a roll-call vote file from the House item and member list.
 *
 * @param item `houseRollCallVote` from the item endpoint
 * @param members `results` from the members endpoint
 * @param sources Provenance of both responses
 * @returns The vote file
 */
export function buildHouseRollCall(item: HouseVoteItem, members: HouseVoteMemberRow[], sources: SourceRef[]): RollCallVoteFile {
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

  const result = item.result ?? "";
  return {
    id: rollCallVoteId(item.congress, "house", item.sessionNumber, item.rollCallNumber),
    congress: item.congress,
    chamber: "house",
    kind: "roll-call",
    session: item.sessionNumber,
    rollNumber: item.rollCallNumber,
    date: item.startDate ?? "",
    question: item.voteQuestion ?? "",
    result,
    outcome: outcomeOf(result),
    voteType: item.voteType,
    subjects: houseSubjects(item),
    officialCounts: official,
    officialCountsSource: "house-vote-party-total",
    partyCounts: { source: "official", parties },
    positions,
    amendmentAuthor: item.amendmentAuthor,
    sourceUpdated: item.updateDate,
    sources,
    revision: 1,
  };
}

/**
 * Party label the record gives each member, for the party check.
 *
 * @param members Member rows
 * @returns bioguide → party code
 */
export function houseRecordParties(members: HouseVoteMemberRow[]): Record<string, string> {
  return Object.fromEntries(members.filter((m) => m.voteParty).map((m) => [m.bioguideID, partyCode(m.voteParty!)]));
}

/**
 * Fetches and builds one House roll call (item + members: two requests).
 *
 * @param client Source client
 * @param congress Congress number
 * @param session Session number
 * @param rollNumber Roll-call number
 * @param options Cache policy (pass `refresh` for a correction)
 * @returns The vote file and the record's party labels
 */
export async function fetchHouseRollCall(
  client: SourceClient,
  congress: number,
  session: number,
  rollNumber: number,
  options: GetOptions = {},
): Promise<{ vote: RollCallVoteFile; recordParties: Record<string, string> }> {
  const base = `/house-vote/${congress}/${session}/${rollNumber}`;
  const item = await client.congress<{ houseRollCallVote: HouseVoteItem }>(base, {}, options);
  const members = await client.congress<{ houseRollCallVoteMemberVotes: { results: HouseVoteMemberRow[] } }>(`${base}/members`, { limit: 500 }, options);
  const rows = members.data.houseRollCallVoteMemberVotes.results ?? [];
  return { vote: buildHouseRollCall(item.data.houseRollCallVote, rows, [item.ref, members.ref]), recordParties: houseRecordParties(rows) };
}
