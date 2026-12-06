/**
 * Subjects (bills, amendments, nominations, treaties): fetch from Congress.gov,
 * detect their voice / consent votes, and build their files.
 */
import { amendmentId, billId, nominationId, treatyId } from "../model/ids.js";
import { getBillState } from "../model/status.js";
import type {
  AmendmentFile,
  BillFile,
  BillStatus,
  Chamber,
  FinalVotes,
  NominationFile,
  SourceRef,
  SubjectRef,
  TimelineEntry,
  TreatyFile,
} from "../model/types.js";
import type { GetOptions, SourceClient } from "../sources/client.js";
import { buildTimeline, detectUnrecordedVotes, type RawAction, type UnrecordedDetection } from "./actions.js";

/** A subject's raw Congress.gov responses. */
export interface RawSubject {
  ref: SubjectRef;
  congress: number;
  detail: Record<string, unknown>;
  actions: RawAction[];
  /** Bills only */
  titles?: Array<Record<string, unknown>>;
  summaries?: Array<Record<string, unknown>>;
  related?: Array<Record<string, unknown>>;
  sources: SourceRef[];
}

/**
 * Congress.gov path of a subject.
 *
 * @param ref Subject
 * @returns e.g. `/bill/119/hr/530`, `/amendment/119/samdt/2307`, `/nomination/119/1272-16`, `/treaty/119/5`
 */
export function subjectApiPath(ref: SubjectRef): string {
  const m = ref.id.match(/^(\d+)-([a-z]+)-(.+)$/);
  if (!m) throw new Error(`Bad subject id ${ref.id}`);
  const [, congress, type, rest] = m;
  switch (ref.type) {
    case "bill":
      return `/bill/${congress}/${type}/${rest}`;
    case "amendment":
      return `/amendment/${congress}/${type}/${rest}`;
    case "nomination":
      return `/nomination/${congress}/${rest}`;
    case "treaty": {
      const [n, suffix] = rest.split("-");
      return `/treaty/${congress}/${n}${suffix ? `/${suffix.toUpperCase()}` : ""}`;
    }
  }
}

/**
 * Fetches a subject's actions (every page).
 *
 * @param client Source client
 * @param ref Subject
 * @param options Cache policy; pass `refresh` when Congress.gov reports the subject changed
 * @returns Actions and provenance
 */
export async function fetchSubjectActions(client: SourceClient, ref: SubjectRef, options: GetOptions = {}): Promise<{ actions: RawAction[]; sources: SourceRef[] }> {
  const { items, refs } = await client.congressList<RawAction>(`${subjectApiPath(ref)}/actions`, "actions", {}, options);
  return { actions: items, sources: refs };
}

/**
 * Fetches a subject's detail and, for bills, titles, summaries and related bills.
 * Only subjects with votes need this; the actions alone decide that.
 *
 * @param client Source client
 * @param ref Subject
 * @param options Cache policy
 * @returns Detail parts and provenance
 */
export async function fetchSubjectDetail(
  client: SourceClient,
  ref: SubjectRef,
  options: GetOptions = {},
): Promise<Pick<RawSubject, "detail" | "titles" | "summaries" | "related" | "sources">> {
  const path = subjectApiPath(ref);
  const detail = await client.congress<Record<string, Record<string, unknown>>>(path, {}, options);
  const out: Pick<RawSubject, "detail" | "titles" | "summaries" | "related" | "sources"> = { detail: detail.data[ref.type] ?? {}, sources: [detail.ref] };
  if (ref.type === "bill") {
    const titles = await client.congressList<Record<string, unknown>>(`${path}/titles`, "titles", {}, options);
    const summaries = await client.congressList<Record<string, unknown>>(`${path}/summaries`, "summaries", {}, options);
    const related = await client.congressList<Record<string, unknown>>(`${path}/relatedbills`, "relatedBills", {}, options);
    out.titles = titles.items;
    out.summaries = summaries.items;
    out.related = related.items;
    out.sources.push(...titles.refs, ...summaries.refs, ...related.refs);
  }
  return out;
}

/**
 * Fetches everything about a subject: detail first, then actions, then (bills) titles, summaries, related bills.
 *
 * @param client Source client
 * @param ref Subject
 * @param options Cache policy
 * @returns Raw responses with provenance
 */
export async function fetchSubject(client: SourceClient, ref: SubjectRef, options: GetOptions = {}): Promise<RawSubject> {
  const actions = await fetchSubjectActions(client, ref, options);
  const detail = await fetchSubjectDetail(client, ref, options);
  return {
    ref,
    congress: Number(ref.id.split("-")[0]),
    ...detail,
    actions: actions.actions,
    sources: [detail.sources[0], ...actions.sources, ...detail.sources.slice(1)],
  };
}

/**
 * Detects a subject's voice / consent votes and builds its merged timeline.
 *
 * @param raw Raw subject
 * @returns Detection and timeline
 */
export function analyseSubject(raw: RawSubject): { detection: UnrecordedDetection; timeline: TimelineEntry[] } {
  const actionsSource = raw.sources.find((s) => s.url.includes("/actions")) ?? raw.sources[0];
  const detection = detectUnrecordedVotes(raw.actions, raw.congress, raw.ref, actionsSource);
  return { detection, timeline: buildTimeline(raw.actions, raw.congress, detection.byAction) };
}

/** What the builders need to know about each vote on a subject. */
export interface VoteMeta {
  chamber: Chamber;
  /** Sort key: `YYYY-MM-DDTHH:MM:SS` Eastern */
  when: string;
}

/**
 * Orders vote ids oldest first.
 *
 * @param ids Vote ids
 * @param meta Vote metadata
 * @returns Sorted unique ids (ids without metadata go last, by id)
 */
export function sortVoteIds(ids: Iterable<string>, meta: Map<string, VoteMeta>): string[] {
  return [...new Set(ids)].sort((a, b) => {
    const ma = meta.get(a)?.when ?? "9999";
    const mb = meta.get(b)?.when ?? "9999";
    return ma.localeCompare(mb) || a.localeCompare(b);
  });
}

const str = (v: unknown): string | undefined => (v === undefined || v === null || v === "" ? undefined : String(v));
const latestActionOf = (d: Record<string, unknown>): { date: string; text: string } | undefined => {
  const la = d.latestAction as { actionDate?: string; text?: string } | undefined;
  return la?.actionDate && la.text ? { date: la.actionDate.slice(0, 10), text: la.text } : undefined;
};
const chamberName = (v: unknown): Chamber | undefined => (/senate/i.test(String(v ?? "")) ? "senate" : /house/i.test(String(v ?? "")) ? "house" : undefined);

/**
 * The last vote in each chamber, when the measure reached the President.
 *
 * @param timeline Merged timeline
 * @param voteIds Votes on the measure, oldest first
 * @param meta Vote metadata
 * @param laws The measure's laws
 * @returns Final votes, empty when the measure never reached the President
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
export function buildBillFile(raw: RawSubject, timeline: TimelineEntry[], voteIds: string[], meta: Map<string, VoteMeta>): BillFile {
  const d = raw.detail;
  const laws = ((d.laws as Array<{ type?: string; number?: string }> | undefined) ?? []).map((l) => ({ type: l.type ?? "", number: l.number ?? "" }));
  const latestAction = latestActionOf(d);
  const status: BillStatus = laws.length ? "becameLaw" : getBillState({ latestAction: { text: latestAction?.text } });
  const sponsor = (d.sponsors as Array<{ bioguideId?: string }> | undefined)?.[0]?.bioguideId;
  const file: BillFile = {
    id: raw.ref.id,
    congress: raw.congress,
    type: String(d.type ?? raw.ref.id.split("-")[1]).toLowerCase(),
    number: Number(d.number ?? raw.ref.id.split("-")[2]),
    title: String(d.title ?? ""),
    titles: (raw.titles ?? []).map((t) => {
      const out: BillFile["titles"][number] = { title: String(t.title ?? ""), titleType: String(t.titleType ?? "") };
      const chamber = str(t.chamberName);
      if (chamber) out.chamber = chamber;
      const version = str(t.billTextVersionCode);
      if (version) out.versionCode = version;
      return out;
    }),
    crsSummaries: (raw.summaries ?? [])
      .map((s) => {
        const out: BillFile["crsSummaries"][number] = {
          versionCode: String(s.versionCode ?? ""),
          actionDate: String(s.actionDate ?? ""),
          actionDesc: String(s.actionDesc ?? ""),
          text: String(s.text ?? ""),
        };
        const updated = str(s.updateDate);
        if (updated) out.updateDate = updated;
        return out;
      })
      .sort((a, b) => a.actionDate.localeCompare(b.actionDate) || a.versionCode.localeCompare(b.versionCode)),
    relatedBills: (raw.related ?? [])
      .filter((r) => r.type && r.number && r.congress)
      .map((r) => ({
        id: billId(Number(r.congress), String(r.type), String(r.number)),
        relationships: ((r.relationshipDetails as Array<{ type?: string; identifiedBy?: string }> | undefined) ?? []).map((x) => ({ type: x.type ?? "", identifiedBy: x.identifiedBy ?? "" })),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    laws,
    status,
    timeline,
    finalVotes: finalVotesOf(timeline, voteIds, meta, laws),
    voteIds,
    sources: raw.sources,
  };
  const introduced = str(d.introducedDate);
  if (introduced) file.introducedDate = introduced;
  const origin = chamberName(d.originChamber);
  if (origin) file.originChamber = origin;
  if (sponsor) file.sponsor = sponsor;
  const policy = str((d.policyArea as { name?: string } | undefined)?.name);
  if (policy) file.policyArea = policy;
  if (latestAction) file.latestAction = latestAction;
  const updated = str(d.updateDate);
  if (updated) file.updateDate = updated;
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
export function buildAmendmentFile(raw: RawSubject, timeline: TimelineEntry[], voteIds: string[]): AmendmentFile {
  const d = raw.detail;
  const file: AmendmentFile = {
    id: raw.ref.id,
    congress: raw.congress,
    type: String(d.type ?? raw.ref.id.split("-")[1]).toLowerCase(),
    number: Number(d.number ?? raw.ref.id.split("-")[2]),
    timeline,
    voteIds,
    sources: raw.sources,
  };
  const chamber = chamberName(d.chamber);
  if (chamber) file.chamber = chamber;
  const purpose = str(d.purpose);
  if (purpose) file.purpose = purpose;
  const description = str(d.description);
  if (description) file.description = description;
  const sponsor = (d.sponsors as Array<{ bioguideId?: string }> | undefined)?.[0]?.bioguideId;
  if (sponsor) file.sponsor = sponsor;
  const amendedAmendment = d.amendedAmendment as { type?: string; number?: string; congress?: number } | undefined;
  const amendedBill = d.amendedBill as { type?: string; number?: string; congress?: number } | undefined;
  if (amendedAmendment?.type && amendedAmendment.number) {
    file.amends = { type: "amendment", id: amendmentId(amendedAmendment.congress ?? raw.congress, amendedAmendment.type, amendedAmendment.number) };
  } else if (amendedBill?.type && amendedBill.number) {
    file.amends = { type: "bill", id: billId(amendedBill.congress ?? raw.congress, amendedBill.type, amendedBill.number) };
  }
  const latestAction = latestActionOf(d);
  if (latestAction) file.latestAction = latestAction;
  const updated = str(d.updateDate);
  if (updated) file.updateDate = updated;
  return file;
}

/**
 * Status of a nomination from its latest action.
 *
 * @param text Latest action text
 * @returns Status
 */
export function nominationStatus(text: string | undefined): NominationFile["status"] {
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
export function buildNominationFile(raw: RawSubject, timeline: TimelineEntry[], voteIds: string[]): NominationFile {
  const d = raw.detail;
  const [, , rest] = raw.ref.id.match(/^(\d+)-pn-(.+)$/) ?? [];
  const [number, part] = (rest ?? "").split("-");
  const nominees = ((d.nominees as Array<Record<string, unknown>> | undefined) ?? []).map((n) => {
    const out: NominationFile["nominees"][number] = {};
    if (str(n.positionTitle)) out.positionTitle = String(n.positionTitle);
    if (str(n.organization)) out.organization = String(n.organization);
    if (typeof n.nomineeCount === "number") out.nomineeCount = n.nomineeCount;
    if (str(n.introText)) out.introText = String(n.introText);
    return out;
  });
  const latestAction = latestActionOf(d);
  const file: NominationFile = {
    id: raw.ref.id,
    congress: raw.congress,
    number: Number(number),
    citation: String(d.citation ?? `PN${number}${part ? `-${part}` : ""}`),
    description: String(d.description ?? nominees.map((n) => [n.positionTitle, n.organization].filter(Boolean).join(", ")).join("; ")),
    nominees,
    status: nominationStatus(latestAction?.text),
    timeline,
    voteIds,
    sources: raw.sources,
  };
  if (part) file.part = part;
  const org = str(d.organization) ?? nominees[0]?.organization;
  if (org) file.organization = org;
  const received = str(d.receivedDate);
  if (received) file.receivedDate = received;
  if (latestAction) file.latestAction = latestAction;
  const type = d.nominationType as { isCivilian?: boolean; isMilitary?: boolean } | undefined;
  if (typeof type?.isCivilian === "boolean") file.isCivilian = type.isCivilian;
  else if (typeof type?.isMilitary === "boolean") file.isCivilian = !type.isMilitary;
  const updated = str(d.updateDate);
  if (updated) file.updateDate = updated;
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
export function buildTreatyFile(raw: RawSubject, timeline: TimelineEntry[], voteIds: string[]): TreatyFile {
  const d = raw.detail;
  const [, , n, suffix] = raw.ref.id.match(/^(\d+)-treaty-(\d+)(?:-([a-z]))?$/) ?? [];
  const file: TreatyFile = {
    id: raw.ref.id,
    congress: raw.congress,
    number: Number(n),
    titles: ((d.titles as Array<{ title?: string }> | undefined) ?? []).map((t) => t.title ?? "").filter(Boolean),
    timeline,
    voteIds,
    sources: raw.sources,
  };
  if (suffix) file.suffix = suffix.toUpperCase();
  const topic = str(d.topic);
  if (topic) file.topic = topic;
  const transmitted = str(d.transmittedDate);
  if (transmitted) file.transmittedDate = transmitted.slice(0, 10);
  const latestAction = latestActionOf(d);
  if (latestAction) file.latestAction = latestAction;
  const updated = str(d.updateDate);
  if (updated) file.updateDate = updated;
  return file;
}

/** A row of a Congress.gov subject list, reduced to what selects a subject. */
export interface ListedSubject {
  ref: SubjectRef;
  updateDate?: string;
}

/**
 * Lists a Congress's subjects of one kind changed since a time (or all).
 *
 * @param client Source client
 * @param congress Congress number
 * @param kind `bill`, `nomination` or `treaty`
 * @param since ISO time of the last run; omitted for a full listing
 * @returns Subjects with their update dates
 */
export async function listSubjects(client: SourceClient, congress: number, kind: "bill" | "nomination" | "treaty", since?: string): Promise<ListedSubject[]> {
  const key = { bill: "bills", nomination: "nominations", treaty: "treaties" }[kind];
  const params: Record<string, string> = {};
  if (since) params.fromDateTime = since.replace(/\.\d+Z$/, "Z");
  const { items } = await client.congressList<Record<string, unknown>>(`/${kind}/${congress}`, key, params, { refresh: true });
  return items.flatMap((r): ListedSubject[] => {
    const updateDate = str(r.updateDate);
    if (kind === "bill") {
      if (!r.type || !r.number) return [];
      return [{ ref: { type: "bill", id: billId(congress, String(r.type), String(r.number)) }, updateDate }];
    }
    if (kind === "nomination") {
      if (!r.number) return [];
      return [{ ref: { type: "nomination", id: nominationId(congress, String(r.number), str(r.partNumber)) }, updateDate }];
    }
    if (!r.number) return [];
    return [{ ref: { type: "treaty", id: treatyId(Number(r.congressReceived ?? congress), String(r.number), str(r.suffix)) }, updateDate }];
  });
}
