/**
 * GovInfo Bill Status XML (`BILLSTATUS-{congress}{type}{number}.xml`) as
 * `XmlUtils.parse(xml, { text: true, arrays: BILL_STATUS_ARRAYS })` returns it:
 * every value is a string and every repeated element is an array.
 *
 * The Library of Congress generates these files from the same records as the
 * Congress.gov API, with the same element names; see
 * https://github.com/usgpo/bill-status. Lists are inline instead of behind
 * `{ count, url }` links. Each type here mirrors the API type it converts to
 * (in `abstract-api.types.ts`), with string values.
 */

/** Elements that are always arrays, whatever their count. */
export const BILL_STATUS_ARRAYS = ["item", "summary", "amendment", "recordedVote", "link"] as const;

/** A list element: `<x><item>…</item></x>`. */
export interface RawItems<T> {
  item?: T[];
}

/** `<recordedVotes><recordedVote>…` */
export interface RawRecordedVotes {
  recordedVote?: Array<Record<string, string>>;
}

/** One `<actions><item>`. */
export interface RawAction {
  actionDate?: string;
  actionTime?: string;
  text?: string;
  type?: string;
  actionCode?: string;
  sourceSystem?: { code?: string; name?: string };
  committees?: RawItems<{ systemCode?: string; name?: string }>;
  recordedVotes?: RawRecordedVotes;
}

/** A sponsor, cosponsor or on-behalf-of sponsor. */
export type RawPerson = Record<string, string>;

/** `<latestAction>` (amendments add `<links>`). */
export interface RawLatestAction {
  actionDate?: string;
  actionTime?: string;
  text?: string;
  links?: { link?: Array<{ name?: string; url?: string }> };
}

/** `<amendedBill>` / `<amendedAmendment>` */
export type RawAmended = Record<string, string>;

/** One `<amendments><amendment>`. */
export interface RawAmendment {
  number?: string;
  congress?: string;
  type?: string;
  description?: string;
  purpose?: string;
  updateDate?: string;
  latestAction?: RawLatestAction;
  sponsors?: RawItems<RawPerson>;
  onBehalfOfSponsor?: RawItems<RawPerson>;
  cosponsors?: RawItems<RawPerson> & { count?: string; countIncludingWithdrawnCosponsors?: string };
  proposedDate?: string;
  submittedDate?: string;
  chamber?: string;
  amendedBill?: RawAmended;
  amendedAmendment?: RawAmended;
  amendmentsToAmendment?: { count?: string };
  textVersions?: { count?: string } & RawItems<unknown>;
  actions?: { count?: string; actions?: RawItems<RawAction> };
}

/** `<bill>` */
export interface RawBill {
  number?: string;
  updateDate?: string;
  updateDateIncludingText?: string;
  originChamber?: string;
  originChamberCode?: string;
  type?: string;
  introducedDate?: string;
  congress?: string;
  constitutionalAuthorityStatementText?: string;
  legislationUrl?: string;
  title?: string;
  committees?: RawItems<unknown>;
  committeeReports?: RawItems<{ citation?: string }>;
  relatedBills?: RawItems<{
    title?: string;
    congress?: string;
    number?: string;
    type?: string;
    latestAction?: RawLatestAction;
    relationshipDetails?: RawItems<{ type?: string; identifiedBy?: string }>;
  }>;
  actions?: RawItems<RawAction>;
  sponsors?: RawItems<RawPerson>;
  cosponsors?: RawItems<RawPerson> & { count?: string; countIncludingWithdrawnCosponsors?: string };
  cboCostEstimates?: RawItems<Record<string, string>>;
  laws?: RawItems<{ type?: string; number?: string }>;
  notes?: RawItems<{ text?: string }>;
  policyArea?: { name?: string };
  subjects?: { legislativeSubjects?: RawItems<unknown>; policyArea?: unknown };
  summaries?: { summary?: Array<Record<string, string>> };
  titles?: RawItems<Record<string, string>>;
  textVersions?: RawItems<unknown>;
  latestAction?: RawLatestAction;
  amendments?: { amendment?: RawAmendment[] };
}

/** The whole file. */
export interface RawBillStatusFile {
  billStatus?: { version?: string; bill?: RawBill };
}
