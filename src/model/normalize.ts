/**
 * Documented normalisations stored beside the official text: cast category,
 * party code, outcome, and dates. Each mapping is fixed here and never decided
 * per vote.
 */
import type { CastCategory, CategoryCounts, VoteOutcome } from "./types.js";

/**
 * Category of an official cast.
 *
 * | Official cast | Category |
 * | --- | --- |
 * | Yea, Aye, Guilty | affirmative |
 * | Nay, No, Not Guilty | negative |
 * | Present (incl. "Present, Giving Live Pair") | present |
 * | Not Voting | notVoting |
 *
 * @param cast Official cast text
 * @returns The category, or null for a cast this table does not know (a data error)
 */
export function castCategory(cast: string): CastCategory | null {
  const c = cast.trim().toLowerCase();
  if (c === "yea" || c === "aye" || c === "guilty") return "affirmative";
  if (c === "nay" || c === "no" || c === "not guilty") return "negative";
  if (c === "present" || c.startsWith("present,")) return "present";
  if (c === "not voting") return "notVoting";
  return null;
}

/** Zeroed category counts. */
export function emptyCounts(): CategoryCounts {
  return { affirmative: 0, negative: 0, present: 0, notVoting: 0 };
}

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
 * Outcome of a vote from its official result text.
 *
 * "Veto Sustained" is a failed override and "Veto Overridden" a passed one;
 * "Guilty" and "Not Guilty" decide an article of impeachment.
 * Otherwise "Sustained" and "Well Taken" (a chair's ruling or a point of order) are the
 * question decided in the affirmative; "Not Sustained", "Not Well Taken",
 * "Rejected", "Failed", "Defeated", "Not Agreed to" are the negative.
 *
 * @param result Official result text, e.g. "Cloture Motion Agreed to"
 * @returns `passed` or `rejected`
 */
export function outcomeOf(result: string): VoteOutcome {
  const r = result.toLowerCase();
  // A veto-override question: the override passes only when the veto is overridden.
  if (/\bveto sustained\b/.test(r)) return "rejected";
  if (/\bveto overridden\b|\boverridden\b/.test(r)) return "passed";
  // Impeachment articles: the question is "guilty or not guilty".
  if (/\bnot guilty\b/.test(r)) return "rejected";
  if (/\bguilty\b/.test(r)) return "passed";
  if (/\bnot (agreed|sustained|well taken|confirmed|passed)\b|\b(rejected|failed|defeated|vetoed)\b|noes had prevailed|noes prevailed/.test(r)) {
    return "rejected";
  }
  if (/\b(passed|agreed|adopted|confirmed|sustained|well taken|concurred|ratified|prevailed)\b/.test(r)) return "passed";
  throw new Error(`Cannot tell the outcome of "${result}"`);
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * UTC offset of America/New_York at a wall-clock time, as `-05:00` or `-04:00`.
 *
 * @param y Year
 * @param mo Month 1–12
 * @param d Day
 * @param h Hour 0–23
 * @param mi Minute
 * @returns Offset string
 */
export function easternOffset(y: number, mo: number, d: number, h: number, mi: number): string {
  // Try both offsets; keep the one whose Eastern rendering matches the wall clock.
  for (const off of [-4, -5]) {
    const utc = Date.UTC(y, mo - 1, d, h - off, mi);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(utc));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    if (get("year") === y && get("month") === mo && get("day") === d && get("hour") === h && get("minute") === mi) {
      return off === -4 ? "-04:00" : "-05:00";
    }
  }
  return "-05:00";
}

/**
 * Parses a senate.gov vote date ("September 29, 2026,  02:21 PM", Eastern time)
 * into ISO 8601 with offset.
 *
 * @param text Date text from `vote_date` or `modify_date`
 * @returns e.g. `2026-09-29T14:21:00-04:00`
 */
export function senateDateToIso(text: string): string {
  const m = text.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}):(\d{2})\s*([AP]M)$/i);
  if (!m) throw new Error(`Unrecognised Senate date "${text}"`);
  const mo = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  if (mo < 1) throw new Error(`Unrecognised month in "${text}"`);
  let h = Number(m[4]) % 12;
  if (m[6].toUpperCase() === "PM") h += 12;
  const y = Number(m[3]), d = Number(m[2]), mi = Number(m[5]);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00${easternOffset(y, mo, d, h, mi)}`;
}

/**
 * Inclusive date range of a Congress: noon January 3 of its first year to noon
 * January 3 two years later, as whole days.
 *
 * @param congress Congress number
 * @returns `{ start, end }` as YYYY-MM-DD
 */
export function congressDateRange(congress: number): { start: string; end: string } {
  const startYear = 1789 + 2 * (congress - 1);
  return { start: `${startYear}-01-03`, end: `${startYear + 2}-01-03` };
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
