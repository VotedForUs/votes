/**
 * Rosters: who held each seat of a chamber during a Congress, with dates and
 * party, so "who was seated on date D" is a filter and party on any date is a
 * lookup. Built from `unitedstates/congress-legislators` terms (see
 * `Legislators.getRoster`).
 */
import type { Chamber, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { RawLegislator } from "./legislators-raw-files.types.js";
import type { RosterFile, Seat } from "./legislators.types.js";
import { congressDateRange, normalizeTermDate, partyCode } from "./normalize.js";

/** House seats whose holder has no floor vote: delegates and the Resident Commissioner. */
export const NON_VOTING_HOUSE_STATES = new Set(["AS", "DC", "GU", "MP", "PR", "VI"]);

/**
 * Builds a chamber's roster for one Congress.
 *
 * @param congress Congress number
 * @param chamber Chamber
 * @param legislators Current and historical YAML records
 * @param lisFor Senate LIS id of a member (`Legislators` knows them from the YAML and senate.gov)
 * @param sources Provenance of the inputs
 * @returns The roster
 */
export function buildRoster(
  congress: number,
  chamber: Chamber,
  legislators: RawLegislator[],
  lisFor: (bioguide: string) => string | undefined,
  sources: SourceRef[],
): RosterFile {
  const { start: congressStart, end: congressEnd } = congressDateRange(congress);
  const termType = chamber === "house" ? "rep" : "sen";
  const seats: Seat[] = [];
  const seen = new Set<string>();
  for (const leg of legislators) {
    const bioguide = leg.id?.bioguide;
    if (!bioguide) continue;
    for (const term of leg.terms ?? []) {
      if (term.type !== termType) continue;
      const termStart = normalizeTermDate(term.start, false);
      const termEnd = normalizeTermDate(term.end, true);
      // A term ending on the first day belongs to the previous Congress; one
      // starting on the last day belongs to the next (the handover is at noon).
      if (termEnd <= congressStart || termStart >= congressEnd) continue;
      const pieces = term.party_affiliations?.length
        ? term.party_affiliations.map((p) => ({ start: normalizeTermDate(p.start, false), end: normalizeTermDate(p.end, true), party: p.party }))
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
          const lis = lisFor(bioguide);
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
  private readonly byBioguide = new Map<string, Seat[]>();

  constructor(public readonly roster: RosterFile) {
    for (const seat of roster.seats) {
      const list = this.byBioguide.get(seat.bioguide) ?? [];
      list.push(seat);
      this.byBioguide.set(seat.bioguide, list);
    }
  }

  /**
   * The seat a member held on a date.
   *
   * @param bioguide Member
   * @param date YYYY-MM-DD (or an ISO time; the date part is used)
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
