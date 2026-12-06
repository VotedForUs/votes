/**
 * Subject files (bills, amendments, nominations, treaties) from their raw
 * Congress.gov responses. Pure: `CongressApi.getSubject` fetches the inputs.
 */
import type {
  AmendmentDetail,
  BillAction,
  BillRelatedBill,
  BillSummary,
  BillTitle,
  Chamber,
  ExtendedBillSummary,
  NominationDetail,
  SourceRef,
  TreatyDetail,
} from "../api-congress-gov/abstract-api.types.js";
import type {
  AmendmentFile,
  BillFile,
  FinalVotes,
  LatestAction,
  NominationFile,
  NominationStatus,
  SubjectFile,
  SubjectRef,
  TimelineEntry,
  TreatyFile,
  VoteFile,
} from "./congress-api.types.js";
import { amendmentId, billId } from "./ids.js";
import { getBillState } from "./bill-state.js";

/** A subject's raw responses, as `CongressApi.getSubject` returns them. */
export type RawSubject =
  | (RawSubjectBase & { ref: SubjectRef & { type: "bill" }; detail: ExtendedBillSummary; titles: BillTitle[]; summaries: BillSummary[]; related: BillRelatedBill[] })
  | (RawSubjectBase & { ref: SubjectRef & { type: "amendment" }; detail: AmendmentDetail })
  | (RawSubjectBase & { ref: SubjectRef & { type: "nomination" }; detail: NominationDetail })
  | (RawSubjectBase & { ref: SubjectRef & { type: "treaty" }; detail: TreatyDetail });

/** Fields every raw subject has. */
export interface RawSubjectBase {
  congress: number;
  actions: BillAction[];
  sources: SourceRef[];
}

/** What the builders need to know about each vote on a subject. */
export interface VoteMeta {
  chamber: Chamber;
  /** Sort key: `YYYY-MM-DDTHH:MM:SS` Eastern */
  when: string;
}

/**
 * Sort key of a vote: its start time (roll call) or action date and time (voice / UC).
 *
 * @param vote Vote file
 * @returns `YYYY-MM-DDTHH:MM:SS`
 */
export function voteMetaOf(vote: VoteFile): VoteMeta {
  return { chamber: vote.chamber, when: vote.kind === "roll-call" ? vote.date.slice(0, 19) : `${vote.date}T${vote.time ?? "00:00:00"}` };
}

/**
 * Orders vote ids oldest first.
 *
 * @param ids Vote ids
 * @param meta Vote metadata
 * @returns Sorted unique ids (ids without metadata go last, by id)
 */
export function sortVoteIds(ids: Iterable<string>, meta: Map<string, VoteMeta>): string[] {
  return [...new Set(ids)].sort((a, b) => (meta.get(a)?.when ?? "9999").localeCompare(meta.get(b)?.when ?? "9999") || a.localeCompare(b));
}

const latestActionOf = (la: { actionDate?: string; text?: string } | undefined): LatestAction | undefined =>
  la?.actionDate && la.text ? { actionDate: la.actionDate.slice(0, 10), text: la.text } : undefined;
const chamberName = (v: unknown): Chamber | undefined => (/senate/i.test(String(v ?? "")) ? "senate" : /house/i.test(String(v ?? "")) ? "house" : undefined);

/**
 * The last vote in each chamber, when the measure reached the President.
 *
 * @param timeline Merged timeline
 * @param voteIds Votes on the measure, oldest first
 * @param meta Vote metadata
 * @param laws The measure's laws
 * @returns Final votes; empty when the measure never reached the President
 */
export function finalVotesOf(timeline: TimelineEntry[], voteIds: string[], meta: Map<string, VoteMeta>, laws: unknown[]): FinalVotes {
  const reached = laws.length > 0 || timeline.some((e) => /presented to (the )?president|vetoed by (the )?president|became public law/i.test(e.text));
  if (!reached) return {};
  const out: FinalVotes = {};
  for (const id of voteIds) {
    const c = meta.get(id)?.chamber;
    if (c) out[c] = id;
  }
  return out;
}

/**
 * Builds a bill file.
 *
 * @param raw Raw bill
 * @param timeline Merged timeline
 * @param voteIds Every vote on the bill, oldest first
 * @param meta Vote metadata
 * @returns The file
 */
export function buildBillFile(raw: Extract<RawSubject, { ref: { type: "bill" } }>, timeline: TimelineEntry[], voteIds: string[], meta: Map<string, VoteMeta>): BillFile {
  const d = raw.detail;
  const laws = d.laws ?? [];
  const latestAction = latestActionOf(d.latestAction);
  const file: BillFile = {
    id: raw.ref.id,
    congress: raw.congress,
    type: String(d.type ?? raw.ref.id.split("-")[1]).toLowerCase(),
    number: Number(d.number ?? raw.ref.id.split("-")[2]),
    title: d.title ?? "",
    titles: raw.titles.map((t) => {
      const out: BillFile["titles"][number] = { title: t.title, titleType: t.titleType };
      if (t.chamberName) out.chamberName = t.chamberName;
      if (t.billTextVersionCode) out.billTextVersionCode = t.billTextVersionCode;
      return out;
    }),
    crsSummaries: [...raw.summaries].sort((a, b) => a.actionDate.localeCompare(b.actionDate) || a.versionCode.localeCompare(b.versionCode)),
    relatedBills: raw.related
      .filter((r) => r.type && r.number && r.congress)
      .map((r) => ({ id: billId(r.congress, r.type, r.number), relationships: r.relationshipDetails ?? [] }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    laws,
    status: laws.length ? "becameLaw" : getBillState(d),
    timeline,
    finalVotes: finalVotesOf(timeline, voteIds, meta, laws),
    voteIds,
    sources: raw.sources,
  };
  if (d.introducedDate) file.introducedDate = d.introducedDate;
  const origin = chamberName(d.originChamber);
  if (origin) file.originChamber = origin;
  const sponsor = d.sponsors?.[0]?.bioguideId;
  if (sponsor) file.sponsor = sponsor;
  if (d.policyArea?.name) file.policyArea = d.policyArea.name;
  if (latestAction) file.latestAction = latestAction;
  if (d.updateDate) file.updateDate = d.updateDate;
  return file;
}

/**
 * Builds an amendment file.
 *
 * @param raw Raw amendment
 * @param timeline Merged timeline
 * @param voteIds Votes on the amendment, oldest first
 * @returns The file
 */
export function buildAmendmentFile(raw: Extract<RawSubject, { ref: { type: "amendment" } }>, timeline: TimelineEntry[], voteIds: string[]): AmendmentFile {
  const d = raw.detail;
  const file: AmendmentFile = {
    id: raw.ref.id,
    congress: raw.congress,
    type: String(d.type ?? raw.ref.id.split("-")[1]).toLowerCase(),
    number: Number(d.number ?? raw.ref.id.split("-")[2]),
    timeline,
    voteIds,
    updateDate: d.updateDate,
    sources: raw.sources,
  };
  const chamber = chamberName(d.chamber);
  if (chamber) file.chamber = chamber;
  if (d.purpose) file.purpose = d.purpose;
  if (d.description) file.description = d.description;
  const sponsor = d.sponsors?.[0]?.bioguideId;
  if (sponsor) file.sponsor = sponsor;
  if (d.amendedAmendment?.type && d.amendedAmendment.number) {
    file.amends = { type: "amendment", id: amendmentId(d.amendedAmendment.congress ?? raw.congress, d.amendedAmendment.type, d.amendedAmendment.number) };
  } else if (d.amendedBill?.type && d.amendedBill.number) {
    file.amends = { type: "bill", id: billId(d.amendedBill.congress ?? raw.congress, d.amendedBill.type, d.amendedBill.number) };
  }
  const latestAction = latestActionOf(d.latestAction);
  if (latestAction) file.latestAction = latestAction;
  return file;
}

/**
 * Status of a nomination from its latest action.
 *
 * @param text Latest action text
 * @returns Status
 */
export function nominationStatus(text: string | undefined): NominationStatus {
  const t = (text ?? "").toLowerCase();
  if (/\bconfirmed\b/.test(t)) return "confirmed";
  if (/withdrawn|withdrawal/.test(t)) return "withdrawn";
  if (/returned to the president/.test(t)) return "returned";
  if (/\b(rejected|not confirmed)\b/.test(t)) return "failed";
  return "pending";
}

/**
 * Builds a nomination file.
 *
 * @param raw Raw nomination
 * @param timeline Merged timeline
 * @param voteIds Votes on the nomination, oldest first
 * @returns The file
 */
export function buildNominationFile(raw: Extract<RawSubject, { ref: { type: "nomination" } }>, timeline: TimelineEntry[], voteIds: string[]): NominationFile {
  const d = raw.detail;
  const [, number, part] = raw.ref.id.match(/^\d+-pn-(\d+)(?:-(\d+))?$/) ?? [];
  const nominees = (d.nominees ?? []).map((n) => {
    const out: NominationFile["nominees"][number] = {};
    if (n.positionTitle) out.positionTitle = n.positionTitle;
    if (n.organization) out.organization = n.organization;
    if (typeof n.nomineeCount === "number") out.nomineeCount = n.nomineeCount;
    if (n.introText) out.introText = n.introText;
    return out;
  });
  const latestAction = latestActionOf(d.latestAction);
  const file: NominationFile = {
    id: raw.ref.id,
    congress: raw.congress,
    number: Number(number),
    citation: d.citation ?? `PN${number}${part ? `-${part}` : ""}`,
    description: d.description ?? nominees.map((n) => [n.positionTitle, n.organization].filter(Boolean).join(", ")).join("; "),
    nominees,
    status: nominationStatus(latestAction?.text),
    receivedDate: d.receivedDate,
    timeline,
    voteIds,
    updateDate: d.updateDate,
    sources: raw.sources,
  };
  if (part) file.part = part;
  const org = d.organization ?? nominees[0]?.organization;
  if (org) file.organization = org;
  if (latestAction) file.latestAction = latestAction;
  if (typeof d.nominationType?.isCivilian === "boolean") file.isCivilian = d.nominationType.isCivilian;
  else if (typeof d.nominationType?.isMilitary === "boolean") file.isCivilian = !d.nominationType.isMilitary;
  return file;
}

/**
 * Builds a treaty file.
 *
 * @param raw Raw treaty
 * @param timeline Merged timeline
 * @param voteIds Votes on the treaty, oldest first
 * @returns The file
 */
export function buildTreatyFile(raw: Extract<RawSubject, { ref: { type: "treaty" } }>, timeline: TimelineEntry[], voteIds: string[]): TreatyFile {
  const d = raw.detail;
  const [, n, suffix] = raw.ref.id.match(/^\d+-treaty-(\d+)(?:-([a-z]))?$/) ?? [];
  const file: TreatyFile = {
    id: raw.ref.id,
    congress: raw.congress,
    number: Number(n),
    titles: d.titles ?? [],
    timeline,
    voteIds,
    updateDate: d.updateDate,
    sources: raw.sources,
  };
  if (suffix) file.suffix = suffix.toUpperCase();
  if (d.topic) file.topic = d.topic;
  if (d.transmittedDate) file.transmittedDate = d.transmittedDate.slice(0, 10);
  return file;
}

/**
 * Builds any subject's file.
 *
 * @param raw Raw subject
 * @param timeline Merged timeline
 * @param voteIds Votes on the subject, oldest first
 * @param meta Vote metadata
 * @returns The file
 */
export function buildSubjectFile(raw: RawSubject, timeline: TimelineEntry[], voteIds: string[], meta: Map<string, VoteMeta>): SubjectFile {
  switch (raw.ref.type) {
    case "bill":
      return buildBillFile(raw as Extract<RawSubject, { ref: { type: "bill" } }>, timeline, voteIds, meta);
    case "amendment":
      return buildAmendmentFile(raw as Extract<RawSubject, { ref: { type: "amendment" } }>, timeline, voteIds);
    case "nomination":
      return buildNominationFile(raw as Extract<RawSubject, { ref: { type: "nomination" } }>, timeline, voteIds);
    case "treaty":
      return buildTreatyFile(raw as Extract<RawSubject, { ref: { type: "treaty" } }>, timeline, voteIds);
  }
}
