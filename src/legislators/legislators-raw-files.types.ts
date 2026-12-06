// Types for raw YAML and XML data from external sources

export type RawLegislatorBio = {
  birthday?: string;
  gender?: string;
  religion?: string;
};

/**
 * Raw legislator ID data from legislators-current.yaml
 */
export type RawLegislatorId = {
  bioguide: string;
  thomas?: string;
  lis?: string;
  govtrack?: number;
  opensecrets?: string;
  votesmart?: number;
  fec?: string[];
  cspan?: number;
  wikipedia?: string;
  house_history?: number;
  ballotpedia?: string;
  maplight?: number;
  icpsr?: number;
  wikidata?: string;
  google_entity_id?: string;
  pictorial?: number;
}

/**
 * Raw legislator name data from legislators-current.yaml
 */
export type RawLegislatorName = {
  first: string;
  last: string;
  official_full?: string;
  nickname?: string;
  middle?: string;
  suffix?: string;
}

/**
 * Raw legislator data from legislators-current.yaml
 * Split id and name into separate exported interfaces for reuse
 */
export type RawLegislator = {
  id: RawLegislatorId;
  name: RawLegislatorName;
  bio: RawLegislatorBio;
  terms: RawLegislatorTerm[];
}

// id and name interfaces are already exported above

/**
 * Raw term data from legislators-current.yaml
 */
export type RawLegislatorTerm = {
  type: string;
  start: string;
  end: string;
  state: string;
  district?: number;
  party: string;
  class?: number;
  state_rank?: string;
  url?: string;
  address?: string;
  office?: string;
  phone?: string;
  fax?: string;
  contact_form?: string;
  rss_url?: string;
  how?: string;
  /** Present when the member changed party during the term */
  party_affiliations?: RawLegislatorPartyAffiliation[];
}

/** A stretch of one party within a YAML term */
export type RawLegislatorPartyAffiliation = {
  start: string;
  end: string;
  party: string;
}

export type RawLegislatorSocial = {
  twitter?: string;
  facebook?: string;
  youtube?: string;
  instagram?: string;
  youtube_id?: string;
  instagram_id?: string;
  twitter_id?: string;
  facebook_id?: string;
}

/**
 * Raw social media data from legislators-social-media.yaml
 */
export type RawLegislatorSocialMedia = {
  id: {
    bioguide: string;
    thomas?: string;
    govtrack?: number;
  };
  social: RawLegislatorSocial;
}

/**
 * One `<senator>` from https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml,
 * as parsed by `XmlUtils` (attributes become `@_name`; text beside attributes becomes `#text`).
 *
 * ```xml
 * <senator lis_member_id="S428">
 *   <name><prefix>Ms.</prefix><first>Angela D.</first><last>Alsobrooks</last><suffix/></name>
 *   <party>D</party><state>MD</state><homeTown>…</homeTown><stateRank>2</stateRank>
 *   <bioguideId>A000382</bioguideId><office>374 Russell</office>
 *   <committees><committee code="SSEV00">Committee on Environment and Public Works</committee>…</committees>
 * </senator>
 * ```
 *
 * The feed lists current senators only and carries no phone number or mailing address.
 */
export type RawSenateMember = {
  /** LIS member id, the only member key in senate.gov roll-call vote XML (e.g. "S428") */
  "@_lis_member_id"?: string;
  name?: {
    prefix?: string;
    first?: string;
    last?: string;
    suffix?: string;
  };
  party?: string;
  state?: string;
  homeTown?: string;
  /** 1 = senior, 2 = junior; the parser turns digits into numbers */
  stateRank?: number | string;
  bioguideId?: string;
  office?: string;
  /** Present for party leaders (e.g. "Majority Leader") */
  leadership_position?: string;
  /** An empty `<committees/>` parses to an empty string */
  committees?: {
    committee?: RawSenateCommittee | RawSenateCommittee[];
  } | string;
}

/**
 * One `<committee code="…">Name</committee>` inside a senator's `<committees>`.
 */
export type RawSenateCommittee = {
  /** Committee name */
  "#text"?: string;
  /** Senate committee code (e.g. "SSFI00") */
  "@_code"?: string;
}

/**
 * Root structure of cvc_member_data.xml. A single `<senator>` parses to an object, several to an array.
 */
export type RawSenateMemberData = {
  senators?: {
    senator?: RawSenateMember | RawSenateMember[];
  };
}

/**
 * Array types for the raw YAML data
 */
export type RawLegislatorsData = RawLegislator[];
export type RawLegislatorsSocialMediaData = RawLegislatorSocialMedia[];

