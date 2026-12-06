/**
 * Rosters: who held each seat of a chamber during a Congress, with dates and
 * party, so "who was seated on date D" is a filter and party on any date is a
 * lookup. Built from `unitedstates/congress-legislators` terms; Senate LIS ids
 * from the YAML, filled in from senate.gov `cvc_member_data.xml`.
 */
import type { RawLegislator, RawSenateMember, RawSenateMemberData } from "../legislators/legislators-raw-files.types.js";
import { congressDateRange, partyCode } from "../model/normalize.js";
import type { Chamber, RosterFile, Seat, SourceRef } from "../model/types.js";

/** House seats whose holder has no floor vote: delegates and the Resident Commissioner. */
export const NON_VOTING_HOUSE_STATES = new Set(["AS", "DC", "GU", "MP", "PR", "VI"]);

/** A YAML term, with the party affiliations some terms carry. */
type Term = RawLegislator["terms"][number] & {
  party_affiliations?: Array<{ start: string; end: string; party: string }>;
};

/** YAML dates may arrive as strings or (unquoted) Date objects. */
function day(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * Normalises a parsed XML child that may be absent, one object, or an array.
 *
 * @param value Parsed element(s)
 * @returns An array
 */
export function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Builds a chamber's roster for one Congress.
 *
 * @param congress Congress number
 * @param chamber Chamber
 * @param legislators Current and historical YAML records
 * @param senateMembers Parsed `cvc_member_data.xml` (for LIS ids)
 * @param sources Provenance of the inputs
 * @returns The roster
 */
export function buildRoster(
  congress: number,
  chamber: Chamber,
  legislators: RawLegislator[],
  senateMembers: RawSenateMemberData | undefined,
  sources: SourceRef[],
): RosterFile {
  const { start: congressStart, end: congressEnd } = congressDateRange(congress);
  const termType = chamber === "house" ? "rep" : "sen";
  const lisFromXml = new Map<string, string>();
  for (const s of toArray<RawSenateMember>(senateMembers?.senators?.senator)) {
    if (s.bioguideId && s["@_lis_member_id"]) lisFromXml.set(s.bioguideId, s["@_lis_member_id"]);
  }

  const seats: Seat[] = [];
  const seen = new Set<string>();
  for (const leg of legislators) {
    const bioguide = leg.id?.bioguide;
    if (!bioguide) continue;
    for (const term of (leg.terms ?? []) as Term[]) {
      if (term.type !== termType) continue;
      const termStart = day(term.start);
      const termEnd = day(term.end);
      // A term ending on the first day belongs to the previous Congress; one
      // starting on the last day belongs to the next (the handover is at noon).
      if (termEnd <= congressStart || termStart >= congressEnd) continue;
      const pieces = term.party_affiliations?.length
        ? term.party_affiliations.map((p) => ({ start: day(p.start), end: day(p.end), party: p.party }))
        : [{ start: termStart, end: termEnd, party: term.party }];
      for (const piece of pieces) {
        if (piece.end <= congressStart || piece.start >= congressEnd) continue;
        const start = piece.start > congressStart ? piece.start : congressStart;
        const end = piece.end < congressEnd ? piece.end : congressEnd;
        const seat: Seat = {
          bioguide,
          state: term.state,
          party: partyCode(piece.party),
          start,
          end,
          votingMember: chamber === "senate" || !NON_VOTING_HOUSE_STATES.has(term.state),
        };
        if (chamber === "house") seat.district = Number(term.district ?? 0);
        if (chamber === "senate") {
          const lis = leg.id.lis ?? lisFromXml.get(bioguide);
          if (lis) seat.lis = lis;
          if (term.class) seat.senateClass = Number(term.class);
        }
        const key = `${bioguide}|${start}|${end}|${seat.party}`;
        if (seen.has(key)) continue; // current + historical files can repeat a member
        seen.add(key);
        seats.push(seat);
      }
    }
  }
  seats.sort((a, b) => a.bioguide.localeCompare(b.bioguide) || a.start.localeCompare(b.start));
  return { congress, chamber, congressStart, congressEnd, seats, sources };
}

/** Lookups over one roster. */
export class RosterIndex {
  private readonly byLis = new Map<string, string>();
  private readonly byBioguide = new Map<string, Seat[]>();

  constructor(public readonly roster: RosterFile) {
    for (const seat of roster.seats) {
      if (seat.lis) this.byLis.set(seat.lis, seat.bioguide);
      const list = this.byBioguide.get(seat.bioguide) ?? [];
      list.push(seat);
      this.byBioguide.set(seat.bioguide, list);
    }
  }

  /**
   * Bioguide id for a Senate LIS member id.
   *
   * @param lis LIS id (e.g. `S428`)
   * @returns Bioguide id, or undefined when no seat carries it
   */
  bioguideForLis(lis: string): string | undefined {
    return this.byLis.get(lis);
  }

  /**
   * The seat a member held on a date.
   *
   * @param bioguide Member
   * @param date YYYY-MM-DD
   * @returns The seat, or undefined when not seated that day
   */
  seatOn(bioguide: string, date: string): Seat | undefined {
    const d = date.slice(0, 10);
    return this.byBioguide.get(bioguide)?.find((s) => s.start <= d && d <= s.end);
  }

  /**
   * Every seat held on a date.
   *
   * @param date YYYY-MM-DD
   * @param votingOnly Leave out House delegates and the Resident Commissioner
   * @returns Seats, in roster order
   */
  seatedOn(date: string, votingOnly = true): Seat[] {
    const d = date.slice(0, 10);
    return this.roster.seats.filter((s) => s.start <= d && d <= s.end && (!votingOnly || s.votingMember));
  }
}
