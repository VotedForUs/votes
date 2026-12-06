// Domain types for legislator data output

import { MemberInfo, Depiction, Chamber, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import { 
  RawLegislatorBio, 
  RawLegislatorTerm, 
  RawLegislatorSocial,
  RawLegislatorId,
  RawLegislatorName,
} from "./legislators-raw-files.types.js";

export type LegislatorBio = RawLegislatorBio & {
  lis_member_id?: string;
  address?: string;
  office?: string;
  phone?: string;
}

/**
 * Legislator ID type that combines:
 * - RawLegislatorId (from legislators-current.yaml)
 * - RawLegislatorSocial (social media properties)
 * - Fallback id properties from RawLegislatorSocialMedia['id']
 */
export type LegislatorId = RawLegislatorId & RawLegislatorSocial & {
  bioguide: string; // required, from RawLegislatorId
  // thomas, govtrack from RawLegislatorId, can be overridden by social media fallback
}

/**
 * Legislator type representing merged data from all sources
 * This combines data from:
 * - api.congress.gov /member endpoint (MemberInfo) - highest priority
 * - cvc_member_data.xml (for senators only) - second priority
 * - legislators-social-media.yaml - third priority
 * - legislators-current.yaml - lowest priority
 * 
 * Extends MemberInfo with additional legacy fields from YAML/XML sources
 */
export type Legislator = MemberInfo & {
  // Legacy fields from YAML/XML that may not be in MemberInfo
  id?: LegislatorId;
  name?: RawLegislatorName;
  bio?: LegislatorBio;
  latest_term?: RawLegislatorTerm;
  
  // Senate LIS member ID (blank for House members)
  lis_member_id?: string;
  
  // Committees (merged from both API and Senate XML)
  committees?: Array<{
    name?: string;
    code?: string;
  }>;
}

export type LegislatorSmall = {
  id: string;
  bioguide: string;
  name?: string;
  lastName?: string;
  state?: string;
  party?: string;
  district?: number;
  nameTitle: string;
  attribution?: string;
  imageUrl?: string;
  stateRank?: string;
  type?: string;
  lis_member_id?: string;
}
// ===== v3: rosters and legislator files (written to disk) =====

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
  sources: SourceRef[];
};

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
