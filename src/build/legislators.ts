/**
 * One legislator file per member, in one shape, from congress-legislators YAML
 * (names, terms, party history, ids) and the Congress.gov member record
 * (portrait, website, whether serving today).
 */
import { partyCode, foldName } from "../model/normalize.js";
import type { Chamber, LegislatorFile, SourceRef } from "../model/types.js";
import type { RawLegislator } from "../legislators/legislators-raw-files.types.js";
import type { GetOptions, SourceClient } from "../sources/client.js";

type Term = RawLegislator["terms"][number] & { party_affiliations?: Array<{ start: string; end: string; party: string }> };

/** The Congress.gov member fields this module reads. */
export interface RawMember {
  bioguideId?: string;
  currentMember?: boolean;
  depiction?: { imageUrl?: string; attribution?: string };
  officialWebsiteUrl?: string;
}

/**
 * Party history from YAML terms, consecutive stretches with one party merged.
 *
 * @param terms YAML terms
 * @param today YYYY-MM-DD; a stretch still running has no `end`
 * @returns History, oldest first
 */
export function partyHistoryOf(terms: Term[], today: string): LegislatorFile["partyHistory"] {
  const pieces = terms
    .flatMap((t) => (t.party_affiliations?.length ? t.party_affiliations.map((p) => ({ party: p.party, start: p.start, end: p.end })) : [{ party: t.party, start: t.start, end: t.end }]))
    .filter((p) => p.party)
    .map((p) => ({ party: partyCode(p.party), start: String(p.start).slice(0, 10), end: String(p.end).slice(0, 10) }))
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
 * @param options Today, LIS ids from senate.gov, the portrait path when downloaded, provenance
 * @returns The file
 */
export function buildLegislatorFile(
  leg: RawLegislator,
  member: RawMember | undefined,
  options: { today: string; lisFromSenate?: Map<string, string>; portraitFile?: string | null; sources: SourceRef[] },
): LegislatorFile {
  const terms = [...((leg.terms ?? []) as Term[])].sort((a, b) => a.start.localeCompare(b.start));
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
  const lis = leg.id.lis ?? options.lisFromSenate?.get(leg.id.bioguide);
  if (lis) file.lis = lis;
  if (member?.depiction?.imageUrl) file.portrait.sourceUrl = member.depiction.imageUrl;
  if (member?.depiction?.attribution) file.portrait.attribution = member.depiction.attribution;
  const website = member?.officialWebsiteUrl ?? latest.url;
  if (website) file.officialWebsiteUrl = website;
  if (Object.keys(ids).length) file.ids = ids;
  return file;
}

/**
 * Fetches a member's Congress.gov record (refreshed weekly) and portrait (once).
 *
 * @param client Source client
 * @param bioguide Member
 * @param portraitPath Absolute path to write the portrait to
 * @param options Cache policy for the record
 * @returns Record, provenance, and whether the portrait is on disk
 */
export async function fetchMember(
  client: SourceClient,
  bioguide: string,
  portraitPath: string,
  options: GetOptions = { maxAgeMs: 7 * 24 * 3600 * 1000 },
): Promise<{ member?: RawMember; ref?: SourceRef; portrait: boolean }> {
  try {
    const res = await client.congress<{ member: RawMember }>(`/member/${bioguide}`, {}, options);
    const url = res.data.member?.depiction?.imageUrl;
    const portrait = url ? await client.download(url, portraitPath).catch(() => false) : false;
    return { member: res.data.member, ref: res.ref, portrait };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { portrait: false };
    throw error;
  }
}
