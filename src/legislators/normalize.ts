/**
 * Normalisations of legislator data shared by the roster, legislator files,
 * `Legislators` and the vote builders.
 */

const PARTY_CODES: Record<string, string> = {
  d: "D",
  democrat: "D",
  democratic: "D",
  r: "R",
  republican: "R",
  i: "I",
  id: "I",
  independent: "I",
  "independent democrat": "I",
  l: "L",
  libertarian: "L",
};

/**
 * Party code from any of the forms the sources use ("D", "Democrat", "Democratic").
 *
 * @param party Party name or code
 * @returns Code (D, R, I, L…); unknown names fall back to their first letter, uppercase
 */
export function partyCode(party: string): string {
  const p = party.trim().toLowerCase();
  if (!p) throw new Error("Empty party");
  return PARTY_CODES[p] ?? p.charAt(0).toUpperCase();
}

/**
 * Lowercase, accent-folded, punctuation-free form of a name, for sorting and search.
 *
 * @param text Any name
 * @returns Normalised text
 */
export function foldName(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Date range of a Congress: Congress N convenes January 3 of 1789 + 2(N − 1).
 *
 * @param congress Congress number
 * @returns First day and the day the next Congress convenes (YYYY-MM-DD)
 */
export function congressDateRange(congress: number): { start: string; end: string } {
  const startYear = 1789 + 2 * (congress - 1);
  return { start: `${startYear}-01-03`, end: `${startYear + 2}-01-03` };
}

/**
 * A YAML term date as YYYY-MM-DD. Terms may give a year only ("2021"), a full
 * date, or (unquoted in the YAML) a Date object.
 *
 * @param value Term date
 * @param endOfPeriod For a missing or year-only date: the end of the period instead of the start
 * @returns ISO date
 */
export function normalizeTermDate(value: unknown, endOfPeriod: boolean): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const dateStr = value === undefined || value === null ? "" : String(value);
  if (!dateStr) return endOfPeriod ? "9999-12-31" : "0001-01-01";
  if (dateStr.length === 4) return endOfPeriod ? `${dateStr}-12-31` : `${dateStr}-01-01`;
  return dateStr.length >= 7 ? dateStr.slice(0, 10) : dateStr + (endOfPeriod ? "-12-31" : "-01-01");
}
