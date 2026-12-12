/**
 * One legislator file per member, in one shape, from congress-legislators YAML
 * (names, terms, party history, ids) and the Congress.gov member record
 * (portrait, website, whether serving today).
 */
import type { Chamber, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { RawLegislator, RawLegislatorSocial, RawLegislatorTerm } from "./legislators-raw-files.types.js";
import type { LegislatorFile, LegislatorMemberFields } from "./legislators.types.js";
import { foldName, normalizeTermDate, partyCode } from "./normalize.js";

/**
 * Party history from YAML terms, consecutive stretches with one party merged.
 *
 * @param terms YAML terms
 * @param today YYYY-MM-DD; a stretch still running has no `end`
 * @returns History, oldest first
 */
export function partyHistoryOf(terms: RawLegislatorTerm[], today: string): LegislatorFile["partyHistory"] {
  const pieces = terms
    .flatMap((t) => (t.party_affiliations?.length ? t.party_affiliations.map((p) => ({ party: p.party, start: p.start, end: p.end })) : [{ party: t.party, start: t.start, end: t.end }]))
    .filter((p) => p.party)
    .map((p) => ({ party: partyCode(p.party), start: normalizeTermDate(p.start, false), end: normalizeTermDate(p.end, true) }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const out: Array<{ party: string; start: string; end: string }> = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && last.party === p.party && p.start <= addDays(last.end, 1)) {
      if (p.end > last.end) last.end = p.end;
    } else {
      out.push({ ...p });
    }
  }
  return out.map((p) => (p.end > today ? { party: p.party, start: p.start } : p));
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Builds a legislator file.
 *
 * @param leg YAML record
 * @param member Congress.gov member record, when fetched
 * @param options Today, the member's LIS id (YAML or senate.gov), official social accounts (YAML), the portrait path when downloaded, provenance
 * @returns The file
 */
export function buildLegislatorFile(
  leg: RawLegislator,
  member: LegislatorMemberFields | undefined,
  options: { today: string; lis?: string; social?: RawLegislatorSocial; portraitFile?: string | null; sources: SourceRef[] },
): LegislatorFile {
  const terms = [...(leg.terms ?? [])].sort((a, b) => a.start.localeCompare(b.start));
  const latest = terms[terms.length - 1];
  if (!latest) throw new Error(`${leg.id.bioguide} has no terms`);
  const name = leg.name;
  const displayName = name.official_full ?? [name.first, name.middle, name.last, name.suffix].filter(Boolean).join(" ");
  const knownAs = [name.nickname, name.first].filter((n): n is string => !!n && !displayName.includes(n));
  const chamber: Chamber = latest.type === "sen" ? "senate" : "house";
  const partyHistory = partyHistoryOf(terms, options.today);
  const ids: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(leg.id)) {
    if (k === "bioguide" || k === "lis") continue;
    if (typeof v === "string" || typeof v === "number") ids[k] = v;
    else if (Array.isArray(v) && v.length) ids[k] = v.join(",");
  }
  const file: LegislatorFile = {
    bioguide: leg.id.bioguide,
    displayName,
    lastName: name.last,
    sortName: foldName([name.last, name.first, name.middle].filter(Boolean).join(" ")),
    knownAs: [...new Set(knownAs)],
    chamber,
    state: latest.state,
    party: partyHistory[partyHistory.length - 1]?.party ?? partyCode(latest.party),
    partyHistory,
    current: member?.currentMember ?? latest.end > options.today,
    portrait: { file: options.portraitFile ?? null },
    sources: options.sources,
  };
  if (name.first) file.firstName = name.first;
  if (chamber === "house") file.district = Number(latest.district ?? 0);
  const lis = options.lis ?? leg.id.lis;
  if (lis) file.lis = lis;
  if (member?.depiction?.imageUrl) file.portrait.sourceUrl = member.depiction.imageUrl;
  if (member?.depiction?.attribution) file.portrait.attribution = member.depiction.attribution;
  const website = member?.officialWebsiteUrl ?? latest.url;
  if (website) file.officialWebsiteUrl = website;
  if (Object.keys(ids).length) file.ids = ids;
  // Account names only: the numeric ids in the YAML exceed what a JSON number holds exactly
  const social: LegislatorFile["social"] = {};
  for (const k of ["twitter", "facebook", "youtube", "instagram"] as const) {
    const v = options.social?.[k];
    if (v !== undefined && v !== null && v !== "") social[k] = String(v);
  }
  if (Object.keys(social).length) file.social = social;
  return file;
}
