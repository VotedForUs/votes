/**
 * Congress.gov actions → merged timeline and unrecorded (voice / unanimous
 * consent) votes.
 *
 * Congress.gov reports most floor actions twice: once from the chamber's feed
 * and once from the Library of Congress, which prefixes its copy ("Passed/agreed
 * to in House: …"). The timeline folds the two; unrecorded votes are detected
 * from chamber reports only, so an echo is never counted as a second vote.
 */
import { rollCallVoteId, unrecordedVoteId } from "../model/ids.js";
import type { Chamber, SubjectRef, TimelineEntry, UnrecordedVoteFile, VoteOutcome } from "../model/types.js";

/** The fields of a Congress.gov action this module reads. */
export interface RawAction {
  actionDate?: string;
  actionTime?: string;
  actionCode?: string;
  text?: string;
  type?: string;
  sourceSystem?: { code?: number; name?: string };
  recordedVotes?: Array<{ chamber?: string; congress?: number; rollNumber?: number; sessionNumber?: number; url?: string; date?: string }>;
}

const LOC_PREFIX = /^(passed\/agreed to in (house|senate)|resolving differences -- (house|senate) actions|failed of passage\/not agreed to in (house|senate)|vetoed by president|became private law|cleared for white house)\s*:\s*/i;

/** Trailing Congressional Record citations, which only the chamber's copy carries. */
const CR_CITATION = /(\s*\((consideration|text|text of [^:]*|CR)\b[^)]*\))+\s*\.?\s*$/i;

/**
 * Who acted. The chamber feed is trusted over `type`, which Congress.gov sets
 * to "President" on some Library of Congress echoes of floor votes.
 *
 * @param action Raw action
 * @returns Actor, or null when the record does not say
 */
export function actorOf(action: RawAction): TimelineEntry["actor"] {
  const source = action.sourceSystem?.name ?? "";
  if (/house/i.test(source)) return "House";
  if (/senate/i.test(source)) return "Senate";
  const type = (action.type ?? "").toLowerCase();
  if (type === "president" || type === "becamelaw") return "President";
  const prefix = (action.text ?? "").match(LOC_PREFIX);
  if (prefix) {
    if (/house/i.test(prefix[0])) return "House";
    if (/senate/i.test(prefix[0])) return "Senate";
  }
  return null;
}

/**
 * Key under which two reports of one action fold: the date and the words,
 * without the Library of Congress prefix, Congressional Record citations,
 * punctuation or case.
 *
 * @param action Raw action
 * @returns Key
 */
export function sameActionKey(action: RawAction): string {
  const text = (action.text ?? "")
    .trim()
    .replace(LOC_PREFIX, "")
    .replace(CR_CITATION, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return `${(action.actionDate ?? "").slice(0, 10)}|${text}`;
}

/**
 * Roll-call vote ids an action records.
 *
 * @param action Raw action
 * @param congress Congress number
 * @returns Vote ids
 */
export function rollCallIdsOf(action: RawAction, congress: number): string[] {
  return (action.recordedVotes ?? [])
    .filter((v) => v.rollNumber && v.sessionNumber && v.chamber)
    .map((v) => rollCallVoteId(v.congress ?? congress, /senate/i.test(v.chamber!) ? "senate" : "house", v.sessionNumber!, v.rollNumber!));
}

const isLibraryOfCongress = (a: RawAction): boolean => /library of congress/i.test(a.sourceSystem?.name ?? "");

/**
 * The merged timeline, oldest first. Reports of one action fold into one entry
 * that keeps whatever either knew: chamber, time, votes; the chamber's own
 * wording wins over the Library of Congress copy.
 *
 * @param actions Raw actions in Congress.gov order (newest first)
 * @param congress Congress number
 * @param extraVoteIds Vote ids to attach to an action beyond its roll calls (unrecorded votes)
 * @returns Entries, oldest first
 */
export function buildTimeline(actions: RawAction[], congress: number, extraVoteIds: Map<RawAction, string[]> = new Map()): TimelineEntry[] {
  const entries = new Map<string, TimelineEntry & { fromChamber: boolean }>();
  for (const action of [...actions].reverse()) {
    const text = (action.text ?? "").trim();
    if (!text || !action.actionDate) continue;
    const key = sameActionKey(action);
    const voteIds = [...rollCallIdsOf(action, congress), ...(extraVoteIds.get(action) ?? [])];
    const actor = actorOf(action);
    const fromChamber = !isLibraryOfCongress(action);
    const seen = entries.get(key);
    if (!seen) {
      const entry: TimelineEntry & { fromChamber: boolean } = { date: action.actionDate.slice(0, 10), actor, text, voteIds: [], fromChamber };
      if (action.actionTime) entry.time = action.actionTime;
      for (const id of voteIds) if (!entry.voteIds.includes(id)) entry.voteIds.push(id);
      entries.set(key, entry);
      continue;
    }
    if (fromChamber && !seen.fromChamber) {
      seen.text = text;
      seen.fromChamber = true;
    }
    if (actor && (!seen.actor || (seen.actor === "President" && actor !== "President"))) seen.actor = actor;
    if (!seen.time && action.actionTime) seen.time = action.actionTime;
    for (const id of voteIds) if (!seen.voteIds.includes(id)) seen.voteIds.push(id);
  }
  return [...entries.values()]
    .map(({ fromChamber: _f, ...entry }) => entry)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
}

/**
 * Wording that names a voice or consent decision but decides nothing a member
 * could be on record for: housekeeping (reconsideration, title amendments),
 * requests and agreements that only schedule, and voice votes superseded by a
 * demand for a recorded vote.
 */
const NOT_A_DECISION = /\breconsider\b|\bpostponed\b|demanded|title of the measure was amended|asked unanimous consent|unanimous consent agreement|\bdischarged\b|laid before|considered by unanimous consent|star print|previous question|withdrawn|indefinitely postponed|ordered to be printed|held at the desk/i;

/**
 * Whether and how an action records an unrecorded vote.
 *
 * Counts a chamber (or, for nominations, unattributed) floor action that
 * decides a question by voice vote, by unanimous consent or without objection,
 * and states the outcome. Roll calls, committee actions and Library of
 * Congress echoes never count.
 *
 * @param action Raw action
 * @returns Kind and outcome, or null
 */
export function classifyUnrecorded(action: RawAction): { kind: "voice" | "unanimous-consent"; outcome: VoteOutcome } | null {
  const t = (action.text ?? "").toLowerCase();
  if (!t || (action.recordedVotes?.length ?? 0) > 0 || isLibraryOfCongress(action)) return null;
  if (/committee/i.test(action.sourceSystem?.name ?? "") || (action.type ?? "").toLowerCase() === "committee") return null;
  let kind: "voice" | "unanimous-consent";
  if (/\bvoice vote\b/.test(t)) kind = "voice";
  else if (/unanimous consent|without objection/.test(t)) kind = "unanimous-consent";
  else return null;
  if (NOT_A_DECISION.test(t)) return null;
  if (/\brejected\b|noes had prevailed|\bnot agreed\b|\bfailed\b/.test(t)) return { kind, outcome: "rejected" };
  if (/\bpassed\b|\bagreed\b|\badopted\b|\bconfirmed\b|ayes had prevailed|\bconcurred\b|\bratified\b/.test(t)) return { kind, outcome: "passed" };
  return null;
}

/**
 * Chamber of an action: its feed, else its wording, else the subject (only the
 * Senate acts on nominations and treaties).
 *
 * @param action Raw action
 * @param subject The subject whose actions these are
 * @returns Chamber, or null when it cannot be told
 */
export function chamberOf(action: RawAction, subject: SubjectRef): Chamber | null {
  const source = action.sourceSystem?.name ?? "";
  if (/house/i.test(source)) return "house";
  if (/senate/i.test(source)) return "senate";
  if (subject.type === "nomination" || subject.type === "treaty") return "senate";
  const t = action.text ?? "";
  if (/\bsenate\b/i.test(t) && !/\bhouse\b/i.test(t)) return "senate";
  if (/\bhouse\b/i.test(t) && !/\bsenate\b/i.test(t)) return "house";
  return null;
}

/** Result of detecting a subject's unrecorded votes. */
export interface UnrecordedDetection {
  votes: UnrecordedVoteFile[];
  /** Vote ids per source action, for {@link buildTimeline} */
  byAction: Map<RawAction, string[]>;
  /** Actions that look like votes but whose chamber could not be told */
  unattributed: RawAction[];
}

/**
 * Detects the voice and unanimous-consent votes in a subject's actions.
 *
 * Ids number same-day votes of one kind in one chamber on one subject by time,
 * then wording, so the order the feed lists them in does not matter.
 *
 * @param actions Raw actions
 * @param congress Congress number
 * @param subject The subject whose actions these are
 * @param source Provenance of the actions
 * @returns Votes, oldest first
 */
export function detectUnrecordedVotes(
  actions: RawAction[],
  congress: number,
  subject: SubjectRef,
  source: { url: string; retrieved: string; sha256: string },
): UnrecordedDetection {
  type Found = { action: RawAction; chamber: Chamber; kind: "voice" | "unanimous-consent"; outcome: VoteOutcome; date: string };
  const found: Found[] = [];
  const unattributed: RawAction[] = [];
  for (const action of actions) {
    const c = classifyUnrecorded(action);
    if (!c || !action.actionDate) continue;
    const chamber = chamberOf(action, subject);
    if (!chamber) {
      unattributed.push(action);
      continue;
    }
    found.push({ action, chamber, ...c, date: action.actionDate.slice(0, 10) });
  }
  found.sort((a, b) => a.date.localeCompare(b.date) || (a.action.actionTime ?? "").localeCompare(b.action.actionTime ?? "") || (a.action.text ?? "").localeCompare(b.action.text ?? ""));

  const ordinals = new Map<string, number>();
  const votes: UnrecordedVoteFile[] = [];
  const byAction = new Map<RawAction, string[]>();
  for (const f of found) {
    const group = `${f.chamber}|${f.date}|${f.kind}`;
    const ordinal = (ordinals.get(group) ?? 0) + 1;
    ordinals.set(group, ordinal);
    const id = unrecordedVoteId(congress, f.chamber, f.date, subject.id, f.kind, ordinal);
    const vote: UnrecordedVoteFile = {
      id,
      congress,
      chamber: f.chamber,
      kind: f.kind,
      date: f.date,
      actionText: (f.action.text ?? "").trim(),
      outcome: f.outcome,
      memberStatus: "noRecordedObjection",
      subjects: [subject],
      sources: [source],
      revision: 1,
    };
    if (f.action.actionTime) vote.time = f.action.actionTime;
    if (f.action.actionCode) vote.actionCode = f.action.actionCode;
    votes.push(vote);
    byAction.set(f.action, [id]);
  }
  return { votes, byAction, unattributed };
}
