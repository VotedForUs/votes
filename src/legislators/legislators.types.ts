/**
 * Roster and legislator files written to disk by `vfu votes-sync`, derived
 * from the YAML record types and Congress.gov's `MemberInfo`.
 */
import type { MemberInfo, Depiction, Chamber, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { RawLegislatorTerm, RawLegislatorSocial, RawLegislatorId, RawLegislatorName } from "./legislators-raw-files.types.js";


/**
 * One continuous stretch of one member in one seat with one party, within a
 * Congress. State, district and senate class come from the YAML term.
 */
export type Seat = Pick<RawLegislatorTerm, "state" | "district"> & {
  bioguide: RawLegislatorId["bioguide"];
  /** Senate LIS member id */
  lis?: string;
  /** Senate class (1, 2, 3) */
  senateClass?: RawLegislatorTerm["class"];
  /** Party code (D, R, I, …) */
  party: string;
  /** First day in this seat with this party (YYYY-MM-DD) */
  start: string;
  /** Last day in this seat with this party, within the Congress (YYYY-MM-DD) */
  end: string;
  /** False for House delegates and the Resident Commissioner */
  votingMember: boolean;
};

/** Who held each seat of one chamber during one Congress. */
export type RosterFile = {
  congress: number;
  chamber: Chamber;
  /** Inclusive date range of the Congress */
  congressStart: string;
  congressEnd: string;
  /** Sorted by bioguide, then start */
  seats: Seat[];
  sources: SourceRef[];
};

/** The Congress.gov member fields a legislator file uses. */
export type LegislatorMemberFields = Pick<MemberInfo, "bioguideId" | "currentMember" | "depiction" | "officialWebsiteUrl">;

/** One member of Congress, in one shape. Names and terms from the YAML; portrait, website and status from Congress.gov. */
export type LegislatorFile = {
  bioguide: RawLegislatorId["bioguide"];
  displayName: string;
  firstName?: RawLegislatorName["first"];
  lastName: RawLegislatorName["last"];
  /** "lastname firstname …", lowercase, accents folded: files a member under their surname */
  sortName: string;
  /** Other names a member goes by (nickname, first name) that `displayName` does not contain */
  knownAs: string[];
  /** Latest chamber */
  chamber: Chamber;
  state: RawLegislatorTerm["state"];
  district?: number;
  /** Latest party code */
  party: string;
  partyHistory: PartyStretch[];
  lis?: string;
  /** Serving today, per Congress.gov */
  current: MemberInfo["currentMember"];
  portrait: LegislatorPortrait;
  officialWebsiteUrl?: MemberInfo["officialWebsiteUrl"];
  /** Other ids from the YAML (govtrack, opensecrets, …); arrays joined with commas */
  ids?: Record<string, string | number>;
  /** Official (not campaign) social accounts, from legislators-social-media.yaml */
  social?: LegislatorSocial;
  sources: SourceRef[];
};

/**
 * Official social account names. A named type: ts-to-zod makes an inline
 * `prop?: Pick<…>` required.
 */
export type LegislatorSocial = Pick<RawLegislatorSocial, "twitter" | "facebook" | "youtube" | "instagram">;

/** A stretch of one party; `end` is absent while it lasts. */
export type PartyStretch = {
  party: string;
  start: string;
  end?: string;
};

/** Portrait: the Congress.gov depiction, plus where the downloaded copy is. */
export type LegislatorPortrait = {
  /** Path of the downloaded image relative to the legislators directory, or null when none was downloaded */
  file: string | null;
  sourceUrl?: Depiction["imageUrl"];
  attribution?: Depiction["attribution"];
};
