/**
 * Record ids: lowercase, URL-safe, permanent.
 *
 * - Roll call: `{congress}-{h|s}-{session}-{roll}` (the chamber's own numbering)
 * - Voice / UC vote: `{congress}-{h|s}-{yyyymmdd}-{subject}-{vv|uc}[-{n}]`, derived
 *   from the action (no official number exists); `-2`, `-3`… only when one
 *   subject has several of the same kind in one chamber on one day
 * - Bill: `{congress}-{type}-{number}`; amendment: `{congress}-{samdt|hamdt|suamdt}-{number}`
 * - Nomination: `{congress}-pn-{number}[-{part}]`; treaty: `{congress}-treaty-{number}[-{suffix}]`
 */
import type { Chamber, SubjectRef, VoteKind } from "./types.js";

/** Congress.gov bill types, lowercase. */
export const BILL_TYPE_CODES = ["hr", "s", "hjres", "sjres", "hconres", "sconres", "hres", "sres"] as const;

/** Congress.gov amendment types, lowercase. */
export const AMENDMENT_TYPE_CODES = ["samdt", "hamdt", "suamdt"] as const;

const chamberLetter = (chamber: Chamber): "h" | "s" => (chamber === "house" ? "h" : "s");

/**
 * Id of a roll-call vote.
 *
 * @param congress Congress number
 * @param chamber Chamber
 * @param session Session number (1 or 2)
 * @param rollNumber The chamber's roll-call number
 * @returns e.g. `119-s-2-251`
 */
export function rollCallVoteId(congress: number, chamber: Chamber, session: number, rollNumber: number): string {
  return `${congress}-${chamberLetter(chamber)}-${session}-${rollNumber}`;
}

/**
 * The short form of a subject id used inside a derived vote id: the subject id
 * without its congress prefix and without the dash between type and number.
 *
 * @param subjectId e.g. `119-sjres-140`, `119-pn-1272-16`
 * @returns e.g. `sjres140`, `pn1272-16`
 */
export function subjectToken(subjectId: string): string {
  const m = subjectId.match(/^\d+-([a-z]+)-(.+)$/);
  if (!m) throw new Error(`Not a subject id: ${subjectId}`);
  return `${m[1]}${m[2]}`;
}

/**
 * Id of a voice or unanimous-consent vote.
 *
 * @param congress Congress number
 * @param chamber Chamber
 * @param date Action date, YYYY-MM-DD
 * @param subjectId The subject the action belongs to
 * @param kind `voice` or `unanimous-consent`
 * @param ordinal 1 for the first such vote on that subject, chamber, day and kind; 2, 3… after
 * @returns e.g. `119-s-20260730-sjres140-vv`
 */
export function unrecordedVoteId(
  congress: number,
  chamber: Chamber,
  date: string,
  subjectId: string,
  kind: Exclude<VoteKind, "roll-call">,
  ordinal = 1,
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad action date: ${date}`);
  const base = `${congress}-${chamberLetter(chamber)}-${date.replaceAll("-", "")}-${subjectToken(subjectId)}-${kind === "voice" ? "vv" : "uc"}`;
  return ordinal > 1 ? `${base}-${ordinal}` : base;
}

/** A parsed vote id. */
export type ParsedVoteId =
  | { kind: "roll-call"; congress: number; chamber: Chamber; session: number; rollNumber: number }
  | { kind: "voice" | "unanimous-consent"; congress: number; chamber: Chamber; date: string; subjectToken: string; ordinal: number };

/**
 * Parses a vote id.
 *
 * @param id A vote id
 * @returns The parts, or null when `id` is not a vote id
 */
export function parseVoteId(id: string): ParsedVoteId | null {
  let m = id.match(/^(\d+)-(h|s)-([12])-(\d+)$/);
  if (m) {
    return { kind: "roll-call", congress: Number(m[1]), chamber: m[2] === "h" ? "house" : "senate", session: Number(m[3]), rollNumber: Number(m[4]) };
  }
  m = id.match(/^(\d+)-(h|s)-(\d{4})(\d{2})(\d{2})-([a-z0-9-]+?)-(vv|uc)(?:-(\d+))?$/);
  if (m) {
    return {
      kind: m[7] === "vv" ? "voice" : "unanimous-consent",
      congress: Number(m[1]),
      chamber: m[2] === "h" ? "house" : "senate",
      date: `${m[3]}-${m[4]}-${m[5]}`,
      subjectToken: m[6],
      ordinal: m[8] ? Number(m[8]) : 1,
    };
  }
  return null;
}

/**
 * Id of a bill or resolution.
 *
 * @param congress Congress number
 * @param type Bill type in any case (`HR`, `hjres`)
 * @param number Bill number
 * @returns e.g. `119-hr-530`
 */
export function billId(congress: number, type: string, number: number | string): string {
  const t = type.toLowerCase();
  if (!(BILL_TYPE_CODES as readonly string[]).includes(t)) throw new Error(`Unknown bill type: ${type}`);
  return `${congress}-${t}-${Number(number)}`;
}

/**
 * Id of an amendment.
 *
 * @param congress Congress number
 * @param type Amendment type in any case (`SAMDT`, `hamdt`)
 * @param number Amendment number
 * @returns e.g. `119-samdt-3937`
 */
export function amendmentId(congress: number, type: string, number: number | string): string {
  const t = type.toLowerCase();
  if (!(AMENDMENT_TYPE_CODES as readonly string[]).includes(t)) throw new Error(`Unknown amendment type: ${type}`);
  return `${congress}-${t}-${Number(number)}`;
}

/**
 * Id of a nomination. Congress.gov splits some nominations into parts
 * (`PN1272-16`); part `00` or none means unsplit.
 *
 * @param congress Congress number
 * @param number Nomination number
 * @param part Part number, if any
 * @returns e.g. `119-pn-1272-16`, `119-pn-373`
 */
export function nominationId(congress: number, number: number | string, part?: string | null): string {
  const p = part && part !== "00" && part !== "0" ? `-${Number(part)}` : "";
  return `${congress}-pn-${Number(number)}${p}`;
}

/**
 * Id of a treaty.
 *
 * @param congress Congress number
 * @param number Treaty number
 * @param suffix Treaty suffix (`A`, `B`…), if any
 * @returns e.g. `119-treaty-5`, `119-treaty-5-a`
 */
export function treatyId(congress: number, number: number | string, suffix?: string | null): string {
  const s = suffix ? `-${suffix.toLowerCase()}` : "";
  return `${congress}-treaty-${Number(number)}${s}`;
}

/** senate.gov `document_type` → Congress.gov bill type. */
const SENATE_DOCUMENT_BILL_TYPES: Record<string, string> = {
  "S.": "s",
  "H.R.": "hr",
  "S.J.Res.": "sjres",
  "H.J.Res.": "hjres",
  "S.Con.Res.": "sconres",
  "H.Con.Res.": "hconres",
  "S.Res.": "sres",
  "H.Res.": "hres",
};

/**
 * Subject of a senate.gov roll-call vote from its `document_type` and `document_number`.
 *
 * @param congress Congress number
 * @param documentType e.g. `S.J.Res.`, `PN`, `Treaty Doc.`
 * @param documentNumber e.g. `197`, `1272-16`, `119-5`
 * @returns The subject, or null when the vote names no measure
 */
export function subjectFromSenateDocument(congress: number, documentType: string, documentNumber: string): SubjectRef | null {
  const type = documentType.trim();
  const num = documentNumber.trim();
  if (!type || !num) return null;
  const billType = SENATE_DOCUMENT_BILL_TYPES[type];
  if (billType) return { type: "bill", id: billId(congress, billType, num) };
  if (type === "PN") {
    const [n, part] = num.split("-");
    return { type: "nomination", id: nominationId(congress, n, part) };
  }
  if (/^treaty/i.test(type)) {
    // "119-5" (congress-number) or "5"; optional letter suffix ("5A")
    const m = num.match(/^(?:(\d+)-)?(\d+)([A-Za-z])?$/);
    if (m) return { type: "treaty", id: treatyId(m[1] ? Number(m[1]) : congress, m[2], m[3]) };
  }
  throw new Error(`Unknown Senate document type "${documentType}" (${documentNumber})`);
}

/**
 * Subject from a citation such as `S.Amdt. 3937`, `H.Amdt. 12` or `S. 1582`.
 *
 * @param congress Congress number
 * @param citation Citation text
 * @returns The subject, or null when the text is empty
 */
export function subjectFromCitation(congress: number, citation: string): SubjectRef | null {
  const text = citation.trim();
  if (!text) return null;
  const amdt = text.match(/^(S|H|S\.?\s?Up)\.?\s?Amdt\.?\s*(\d+)$/i);
  if (amdt) {
    const prefix = amdt[1].toLowerCase().replace(/[.\s]/g, "");
    const type = prefix === "h" ? "hamdt" : prefix === "sup" ? "suamdt" : "samdt";
    return { type: "amendment", id: amendmentId(congress, type, amdt[2]) };
  }
  const m = text.match(/^([A-Za-z.]+?)\s*(\d+)$/);
  if (m) {
    const key = m[1].replace(/\s+/g, "");
    const billType = SENATE_DOCUMENT_BILL_TYPES[key.endsWith(".") ? key : `${key}.`];
    if (billType) return { type: "bill", id: billId(congress, billType, m[2]) };
  }
  throw new Error(`Unrecognised citation "${citation}"`);
}

/**
 * Subject type of a subject id.
 *
 * @param id e.g. `119-hr-1`, `119-samdt-2307`, `119-pn-1272-16`, `119-treaty-5`
 * @returns Type
 */
export function subjectTypeOfId(id: string): SubjectRef["type"] {
  const type = id.split("-")[1];
  if (type === "pn") return "nomination";
  if (type === "treaty") return "treaty";
  if ((AMENDMENT_TYPE_CODES as readonly string[]).includes(type)) return "amendment";
  return "bill";
}
