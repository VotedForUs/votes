/**
 * GovInfo's Bill Status bulk data: every bill of a Congress, with its actions,
 * titles, CRS summaries, related bills and amendments (each with its own
 * actions), one XML file per bill and one zip per bill type.
 *
 * The Library of Congress generates these files from the same records as the
 * Congress.gov API, so each file converts into the API's own response types
 * ({@link ExtendedBillSummary}, {@link BillAction}, …) and the rest of the
 * pipeline cannot tell the two apart. What the XML does not carry is the
 * API's own links (`url` fields, `{ count, url }` list links); they are
 * rebuilt from ids exactly as the API writes them.
 *
 * The bulk files trail the API: GPO writes a file a few hours after the
 * record changes, and a file can stall. Use them as a baseline and let the
 * API decide what is current (compare `updateDate`).
 */
import type {
  AmendedItem,
  AmendmentDetail,
  AmendmentSponsor,
  BillAction,
  BillLatestAction,
  BillRelatedBill,
  BillSponsor,
  BillSummary,
  BillTitle,
  ChamberCodes,
  Chambers,
  BillTypes,
  CongressApiLink,
  ExtendedBillSummary,
  RecordedVote,
  SourceRef,
} from "../api-congress-gov/abstract-api.types.js";
import { BILL_TYPES } from "../api-congress-gov/abstract-api.types.js";
import { sourceRefFor } from "../utils/source-ref.js";
import { XmlUtils } from "../utils/xml-utils.js";
import { ZipUtils } from "../utils/zip-utils.js";
import type { RetryPolicy } from "../utils/source-ref.js";
import {
  BILL_STATUS_ARRAYS,
  type RawAction,
  type RawAmended,
  type RawAmendment,
  type RawBill,
  type RawBillStatusFile,
  type RawItems,
  type RawLatestAction,
  type RawPerson,
} from "./govinfo-raw-files.types.js";

/** GovInfo's Bill Status bulk data repository. */
export const BILL_STATUS_BASE_URL = "https://www.govinfo.gov/bulkdata/BILLSTATUS";

const API = "https://api.congress.gov/v3";

/** One amendment from a Bill Status file, in API shapes. */
export interface BillStatusAmendment {
  /** As `/amendment/{congress}/{type}/{number}` returns it */
  detail: AmendmentDetail;
  /** As `/amendment/{congress}/{type}/{number}/actions` returns them (newest first) */
  actions: BillAction[];
}

/** One bill from a Bill Status file, in API shapes. */
export interface BillStatusRecord {
  /** As `/bill/{congress}/{type}/{number}` returns it */
  detail: ExtendedBillSummary;
  /** As `/actions` returns them (newest first) */
  actions: BillAction[];
  titles: BillTitle[];
  summaries: BillSummary[];
  related: BillRelatedBill[];
  /** Amendments to the bill, each with its actions */
  amendments: BillStatusAmendment[];
  /** The file this came from: its own URL on GovInfo, when it was retrieved, its SHA-256 */
  source: SourceRef;
}

/**
 * URL of one bill's Bill Status file.
 *
 * @param congress Congress number
 * @param type Bill type, any case
 * @param number Bill number
 * @returns URL
 */
export function billStatusFileUrl(congress: number, type: string, number: string | number): string {
  const t = type.toLowerCase();
  return `${BILL_STATUS_BASE_URL}/${congress}/${t}/BILLSTATUS-${congress}${t}${number}.xml`;
}

/**
 * URL of the zip holding every Bill Status file of one type.
 *
 * @param congress Congress number
 * @param type Bill type, any case
 * @returns URL
 */
export function billStatusZipUrl(congress: number, type: string): string {
  const t = type.toLowerCase();
  return `${BILL_STATUS_BASE_URL}/${congress}/${t}/BILLSTATUS-${congress}-${t}.zip`;
}

/**
 * Converts one Bill Status XML file into API shapes.
 *
 * @param xml File text, exactly as published
 * @param source Provenance of that text (its own GovInfo URL)
 * @returns The bill, or `undefined` when the file has no `<bill>`
 */
export function parseBillStatus(xml: string, source: SourceRef): BillStatusRecord | undefined {
  const raw = XmlUtils.parse<RawBillStatusFile>(xml, { text: true, arrays: BILL_STATUS_ARRAYS });
  const b = raw.billStatus?.bill;
  if (!b?.type || !b.number) return undefined;
  return {
    detail: billDetail(b),
    actions: (b.actions?.item ?? []).map(action),
    titles: (b.titles?.item ?? []).map(title),
    summaries: (b.summaries?.summary ?? []).map(summary),
    related: (b.relatedBills?.item ?? []).map(relatedBill),
    amendments: (b.amendments?.amendment ?? []).map(amendment),
    source,
  };
}

/**
 * Downloads one bill type's zip and converts every file in it.
 *
 * @param congress Congress number
 * @param type Bill type, any case
 * @param options Retry policy
 * @returns Bills, keyed by `{type}{number}` in lower case (e.g. `hr5235`)
 */
export async function downloadBillStatus(congress: number, type: string, options: { retry?: RetryPolicy } = {}): Promise<Map<string, BillStatusRecord>> {
  const t = type.toLowerCase();
  const prefix = `BILLSTATUS-${congress}${t}`;
  const { files, source: zip } = await ZipUtils.downloadText(billStatusZipUrl(congress, t), {
    include: (name) => name.startsWith(prefix) && name.endsWith(".xml"),
    retry: options.retry,
  });
  const retrieved = new Date(zip.retrieved);
  const out = new Map<string, BillStatusRecord>();
  for (const [name, xml] of files) {
    const number = name.slice(prefix.length, -".xml".length);
    if (!/^\d+$/.test(number)) continue;
    const record = parseBillStatus(xml, sourceRefFor(billStatusFileUrl(congress, t, number), xml, retrieved));
    if (record) out.set(`${t}${number}`, record);
  }
  return out;
}

/**
 * Bill types with Bill Status zips (every type Congress.gov lists).
 *
 * @returns Lower-case bill types
 */
export function billStatusTypes(): string[] {
  return BILL_TYPES.map((t) => t.toLowerCase());
}

// ===== conversion =====

/**
 * An integer the XML carries as text.
 *
 * @param s Text
 * @returns The number, or `undefined` for missing or non-numeric text
 */
function int(s: string | undefined): number | undefined {
  return s !== undefined && /^-?\d+$/.test(s) ? Number(s) : undefined;
}

/**
 * Copies the keys that have a value, in order (the API leaves absent fields out).
 *
 * @param entries Key/value pairs
 * @returns Object without `undefined` values
 */
function compact<T>(entries: Array<[string, unknown]>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) if (v !== undefined) out[k] = v;
  return out as T;
}

/**
 * The API's `{ count, url }` link to a sub-list.
 *
 * @param path API path, e.g. `/bill/119/hr/1/actions`
 * @param count Items in the list
 * @param extra More counts (cosponsors' `countIncludingWithdrawnCosponsors`)
 * @returns Link, or `undefined` when there is no count
 */
function link(path: string, count: number | undefined, extra: Partial<CongressApiLink> = {}): CongressApiLink | undefined {
  if (count === undefined) return undefined;
  return compact<CongressApiLink>([["count", count], ...Object.entries(extra), ["url", `${API}${path}?format=json`]]);
}

/**
 * The API's cosponsors link. Amendment files carry both counts; bill files
 * list the cosponsors only, so the counts come from the list (`count` leaves
 * out withdrawn cosponsors, as the API does).
 *
 * @param path API path of the bill or amendment
 * @param c `<cosponsors>`
 * @returns Link, or `undefined` without cosponsors
 */
function cosponsorLink(path: string, c: (RawItems<RawPerson> & { count?: string; countIncludingWithdrawnCosponsors?: string }) | undefined): CongressApiLink | undefined {
  const items = c?.item ?? [];
  const all = int(c?.countIncludingWithdrawnCosponsors) ?? items.length;
  const current = int(c?.count) ?? items.filter((p) => !p.sponsorshipWithdrawnDate).length;
  return all || current ? link(`${path}/cosponsors`, current, { countIncludingWithdrawnCosponsors: all }) : undefined;
}

/**
 * A member's API URL.
 *
 * @param bioguide Bioguide id
 * @returns URL
 */
function memberUrl(bioguide: string): string {
  return `${API}/member/${bioguide}?format=json`;
}

/**
 * A committee's API URL. The chamber is the first letter of its system code.
 *
 * @param systemCode e.g. `ssbk00`
 * @returns URL
 */
function committeeUrl(systemCode: string): string {
  const chamber = { h: "house", s: "senate", j: "joint" }[systemCode[0]] ?? "joint";
  return `${API}/committee/${chamber}/${systemCode}?format=json`;
}

/**
 * A bill's API URL.
 *
 * @param congress Congress
 * @param type Bill type
 * @param number Number
 * @returns URL
 */
function billUrl(congress: number | string, type: string, number: number | string): string {
  return `${API}/bill/${congress}/${type.toLowerCase()}/${number}?format=json`;
}

/**
 * Converts an action.
 *
 * @param a `<item>`
 * @returns As the API returns it
 */
function action(a: RawAction): BillAction {
  const committees = (a.committees?.item ?? []).map((c) => ({ name: c.name ?? "", systemCode: c.systemCode ?? "", url: committeeUrl(c.systemCode ?? "") }));
  const votes = (a.recordedVotes?.recordedVote ?? []).map(
    (v): RecordedVote => ({
      chamber: v.chamber ?? "",
      congress: int(v.congress) ?? 0,
      date: v.date ?? "",
      rollNumber: int(v.rollNumber) ?? 0,
      sessionNumber: int(v.sessionNumber) ?? 0,
      url: v.url ?? "",
    }),
  );
  return compact<BillAction>([
    ["actionCode", a.actionCode],
    ["actionDate", a.actionDate ?? ""],
    ["actionTime", a.actionTime],
    ["committees", committees.length ? committees : undefined],
    ["recordedVotes", votes.length ? votes : undefined],
    ["sourceSystem", a.sourceSystem ? compact([["code", int(a.sourceSystem.code)], ["name", a.sourceSystem.name ?? ""]]) : undefined],
    ["text", a.text],
    ["type", a.type],
  ]);
}

/**
 * Converts a latest action.
 *
 * @param l `<latestAction>`
 * @returns As the API returns it
 */
function latestAction(l: RawLatestAction | undefined): (BillLatestAction & { links?: Array<{ name: string; url: string }> }) | undefined {
  if (!l) return undefined;
  const links = (l.links?.link ?? []).map((k) => ({ name: k.name ?? "", url: k.url ?? "" }));
  return compact([
    ["actionDate", l.actionDate ?? ""],
    ["actionTime", l.actionTime],
    ["links", links.length ? links : undefined],
    ["text", l.text ?? ""],
  ]);
}

/**
 * Converts a sponsor (bills carry `district` and `isByRequest`).
 *
 * @param p `<item>`
 * @returns As the API returns it
 */
function sponsor(p: RawPerson): BillSponsor & { isByRequest?: string } {
  return compact([
    ["bioguideId", p.bioguideId ?? ""],
    ["district", int(p.district)],
    ["firstName", p.firstName ?? ""],
    ["fullName", p.fullName ?? ""],
    ["isByRequest", p.isByRequest],
    ["lastName", p.lastName ?? ""],
    ["middleName", p.middleName],
    ["party", p.party ?? ""],
    ["state", p.state ?? ""],
    ["type", p.type],
    ["url", memberUrl(p.bioguideId ?? "")],
  ]);
}

/**
 * Converts a title.
 *
 * @param t `<item>`
 * @returns As `/titles` returns it
 */
function title(t: Record<string, string>): BillTitle {
  return compact<BillTitle>([
    ["billTextVersionCode", t.billTextVersionCode],
    ["billTextVersionName", t.billTextVersionName],
    ["chamberCode", t.chamberCode],
    ["chamberName", t.chamberName],
    ["title", t.title ?? ""],
    ["titleType", t.titleType ?? ""],
    ["titleTypeCode", int(t.titleTypeCode) ?? 0],
    ["updateDate", t.updateDate],
  ]);
}

/**
 * Converts a CRS summary.
 *
 * @param s `<summary>`
 * @returns As `/summaries` returns it
 */
function summary(s: Record<string, string>): BillSummary {
  return compact<BillSummary>([
    ["actionDate", s.actionDate ?? ""],
    ["actionDesc", s.actionDesc ?? ""],
    ["text", s.text ?? ""],
    ["updateDate", s.updateDate],
    ["versionCode", s.versionCode ?? ""],
  ]);
}

/**
 * Converts a related bill.
 *
 * @param r `<item>`
 * @returns As `/relatedbills` returns it
 */
function relatedBill(r: NonNullable<NonNullable<RawBill["relatedBills"]>["item"]>[number]): BillRelatedBill {
  const congress = int(r.congress) ?? 0;
  return compact<BillRelatedBill>([
    ["congress", congress],
    ["latestAction", latestAction(r.latestAction)],
    ["number", r.number ?? ""],
    ["relationshipDetails", (r.relationshipDetails?.item ?? []).map((d) => ({ identifiedBy: d.identifiedBy ?? "", type: d.type ?? "" }))],
    ["title", r.title ?? ""],
    ["type", r.type ?? ""],
    ["url", billUrl(congress, r.type ?? "", r.number ?? "")],
  ]);
}

/**
 * Converts a bill's `<bill>` element into the detail response.
 *
 * @param b `<bill>`
 * @returns As `/bill/{congress}/{type}/{number}` returns it
 */
function billDetail(b: RawBill): ExtendedBillSummary {
  const path = `/bill/${b.congress}/${(b.type ?? "").toLowerCase()}/${b.number}`;
  const count = (list: unknown[] | undefined) => (list?.length ? list.length : undefined);
  const subjects = (b.subjects?.legislativeSubjects?.item?.length ?? 0) + (b.subjects?.policyArea ? 1 : 0);
  return compact<ExtendedBillSummary>([
    ["actions", link(`${path}/actions`, count(b.actions?.item))],
    ["amendments", link(`${path}/amendments`, count(b.amendments?.amendment))],
    ["cboCostEstimates", b.cboCostEstimates?.item?.length ? b.cboCostEstimates.item.map((c) => compact([["description", c.description ?? ""], ["pubDate", c.pubDate ?? ""], ["title", c.title ?? ""], ["url", c.url ?? ""]])) : undefined],
    ["committeeReports", b.committeeReports?.item?.length ? b.committeeReports.item.map((r) => ({ citation: r.citation ?? "", url: "" })) : undefined],
    ["committees", link(`${path}/committees`, count(b.committees?.item))],
    ["congress", int(b.congress) ?? 0],
    ["constitutionalAuthorityStatementText", b.constitutionalAuthorityStatementText],
    ["cosponsors", cosponsorLink(path, b.cosponsors)],
    ["introducedDate", b.introducedDate],
    ["latestAction", latestAction(b.latestAction)],
    ["laws", b.laws?.item?.length ? b.laws.item.map((l) => ({ number: l.number ?? "", type: l.type ?? "" })) : undefined],
    ["legislationUrl", b.legislationUrl],
    ["notes", b.notes?.item?.length ? b.notes.item.map((n) => ({ text: n.text ?? "" })) : undefined],
    ["number", b.number ?? ""],
    ["originChamber", b.originChamber as Chambers],
    ["originChamberCode", b.originChamberCode as ChamberCodes],
    ["policyArea", b.policyArea?.name ? { name: b.policyArea.name } : undefined],
    ["relatedBills", link(`${path}/relatedbills`, count(b.relatedBills?.item))],
    ["sponsors", b.sponsors?.item?.length ? b.sponsors.item.map(sponsor) : undefined],
    ["subjects", link(`${path}/subjects`, subjects || undefined)],
    ["summaries", link(`${path}/summaries`, count(b.summaries?.summary))],
    ["textVersions", link(`${path}/text`, count(b.textVersions?.item))],
    ["title", b.title ?? ""],
    ["titles", link(`${path}/titles`, count(b.titles?.item))],
    ["type", b.type as BillTypes],
    ["updateDate", b.updateDate],
    ["updateDateIncludingText", b.updateDateIncludingText],
  ]);
}

/**
 * Converts an amended bill or amendment reference.
 *
 * @param a `<amendedBill>` / `<amendedAmendment>`
 * @param kind Which
 * @returns As the API returns it
 */
function amended(a: RawAmended | undefined, kind: "bill" | "amendment"): AmendedItem | undefined {
  if (!a?.type || !a.number) return undefined;
  const congress = int(a.congress) ?? 0;
  const url = kind === "bill" ? billUrl(congress, a.type, a.number) : `${API}/amendment/${congress}/${a.type.toLowerCase()}/${a.number}?format=json`;
  return compact<AmendedItem>([
    ["congress", congress],
    ["description", a.description],
    ["number", a.number],
    ["originChamber", a.originChamber],
    ["originChamberCode", a.originChamberCode],
    ["purpose", a.purpose],
    ["title", a.title],
    ["type", a.type],
    ["updateDateIncludingText", a.updateDateIncludingText],
    ["url", url],
  ]);
}

/**
 * Converts one `<amendment>`.
 *
 * @param a `<amendment>`
 * @returns Detail and actions as the API returns them
 */
function amendment(a: RawAmendment): BillStatusAmendment {
  const path = `/amendment/${a.congress}/${(a.type ?? "").toLowerCase()}/${a.number}`;
  const actions = (a.actions?.actions?.item ?? []).map(action);
  const textVersions = int(a.textVersions?.count) ?? (a.textVersions?.item?.length || undefined);
  const detail = compact<AmendmentDetail>([
    ["actions", link(`${path}/actions`, int(a.actions?.count) ?? (actions.length || undefined))],
    ["amendedAmendment", amended(a.amendedAmendment, "amendment")],
    ["amendedBill", amended(a.amendedBill, "bill")],
    ["amendmentsToAmendment", link(`${path}/amendments`, int(a.amendmentsToAmendment?.count))],
    ["chamber", a.chamber],
    ["congress", int(a.congress) ?? 0],
    ["cosponsors", cosponsorLink(path, a.cosponsors)],
    ["description", a.description],
    ["latestAction", latestAction(a.latestAction)],
    ["number", a.number ?? ""],
    ["onBehalfOfSponsor", a.onBehalfOfSponsor?.item?.length ? a.onBehalfOfSponsor.item.map((p) => sponsor(p) as AmendmentSponsor & { type: string }) : undefined],
    ["proposedDate", a.proposedDate],
    ["purpose", a.purpose],
    ["sponsors", a.sponsors?.item?.length ? a.sponsors.item.map((p) => sponsor(p) as AmendmentSponsor) : undefined],
    ["submittedDate", a.submittedDate],
    ["textVersions", link(`${path}/text`, textVersions)],
    ["type", a.type ?? ""],
    ["updateDate", a.updateDate ?? ""],
  ]);
  return { detail, actions };
}
