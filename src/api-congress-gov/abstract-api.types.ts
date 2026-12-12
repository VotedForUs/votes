/**
 * API Response types for Congress.gov endpoints
 * These types match the expected structure from api.congress.gov responses
 */

// ===== COMMON RESPONSE TYPES =====
// export type TNumber = number;
// export type TYear = `${TNumber}${TNumber}${TNumber}`;
// export type TMonth = `${TNumber}${TNumber}`;
// export type TDay = `${TNumber}${TNumber}`;
// export type TDateISODate = `${TYear}-${TMonth}-${TDay}`;
// export type THour = `${TNumber}${TNumber}`;
// export type TMinute = `${TNumber}${TNumber}`;
// export type TSecond = `${TNumber}${TNumber}`;
// export type TTimeISOTime = `${THour}:${TMinute}:${TSecond}`;
// export type TDateTimeISO = `${TDateISODate}T${TTimeISOTime}`;

export type CongressApiRequest = {
  congress?: string;
  contentType: string;
  format: string;
  session?: string;
}

/**
 * Provenance of one fetched document (Congress.gov response, senate.gov XML,
 * congress-legislators YAML): where it came from, when, and the SHA-256 of the
 * response body as received. The URL never carries the API key.
 */
export type SourceRef = {
  url: string;
  retrieved: string;
  sha256: string;
}

export type CongressApiPagination = {
  count: number;
  next?: string;
  prev?: string;
}

export type CongressApiParams = {
  format?: 'xml' | 'json';
}

export type CongressApiParamsList = CongressApiParams & {
  offset?: number;
  limit?: number;
}

export type MemberListParams = CongressApiParamsList & {
  currentMember?: boolean;
  fromDateTime?: string;
  toDateTime?: string;
}

// House Votes API params
export type HouseVoteListParams = CongressApiParamsList;

// Bill API params
export type BillListParams = CongressApiParamsList & {
  fromDateTime?: string;
  toDateTime?: string;
}

export type BillActionsParams = CongressApiParamsList;

export type BillTitlesParams = CongressApiParamsList;

// Member Legislation API params
export type SponsoredLegislationParams = CongressApiParamsList;

export type CosponsoredLegislationParams = CongressApiParamsList;

// Committee API params
export type CommitteeListParams = CongressApiParamsList;

// Nomination API params
export type NominationListParams = CongressApiParamsList & {
  fromDateTime?: string;
  toDateTime?: string;
};

export type TreatyListParams = NominationListParams;

// ===== BASE INFO TYPES =====

export type PartyHistory = {
  partyAbbreviation: string;
  partyName: string;
  startYear: number;
}

export type Leadership = {
  congress?: number;
  current?: boolean;
  type?: string;
}

export type PreviousName = {
  directOrderName: string;
  endDate?: string;
  firstName: string;
  honorificName: string;
  invertedOrderName: string;
  lastName: string;
  startDate: string;
}

export type AddressInformation = {
  city: string;
  district: string;
  officeAddress: string;
  phoneNumber: string;
  zipCode: number;
}

export type Depiction = {
  attribution?: string;
  imageUrl: string;
}

export type LegislationReference = {
  count: number;
  url: string;
}

export type MemberTerm = {
  chamber: string;
  congress: number;
  district?: number;
  endYear: number;
  memberType: string;
  startYear: number;
  stateCode: string;
  stateName: string;
}

export type MemberInfo = {
  addressInformation?: AddressInformation;
  bioguideId: string;
  birthYear?: string;
  cosponsoredLegislation?: LegislationReference;
  currentMember: boolean;
  depiction?: Depiction;
  directOrderName: string;
  district?: number;
  firstName: string;
  honorificName: string;
  invertedOrderName: string;
  lastName: string;
  leadership?: Leadership[];
  middleName?: string;
  nickName?: string;
  officialWebsiteUrl?: string;
  party: string;
  partyHistory: PartyHistory[];
  previousNames?: PreviousName[];
  sponsoredLegislation?: LegislationReference;
  state: string;
  terms: MemberTerm[];
  updateDate: string;
  url: string;
}

export type CommitteeInfo = {
  chamber: string;
  name: string;
  systemCode: string;
  type: string;
  url: string;
  updateDate: string;
}

/** Row of the /nomination/{congress} list */
export type NominationInfo = {
  citation: string;
  congress: number;
  description: string;
  latestAction?: {
    actionDate: string;
    text: string;
  };
  nominationType?: NominationType;
  number: number;
  organization?: string;
  /** "00" when the nomination is not split into parts */
  partNumber: string;
  receivedDate: string;
  url: string;
  updateDate: string;
}

export type NominationType = {
  isCivilian?: boolean;
  isMilitary?: boolean;
}

export type Nominee = {
  introText?: string;
  nomineeCount?: number;
  ordinal?: number;
  organization?: string;
  positionTitle?: string;
  url?: string;
}

/** /nomination/{congress}/{number}[-{part}] */
export type NominationDetail = Omit<NominationInfo, 'url'> & {
  actions?: { count: number; url: string };
  authorityDate?: string;
  committees?: { count: number; url: string };
  isList?: boolean;
  nominees?: Nominee[];
}

// ===== HOUSE VOTES TYPES =====

export type HouseVoteParty = {
  name?: string;
  type?: string;
}

/**
 * House vote party total structure from API
 * Represents vote counts for a specific party
 */
export type HouseVotePartyTotal = {
  party?: HouseVoteParty;
  voteParty?: string;
  yeaTotal?: number;
  nayTotal?: number;
  presentTotal?: number;
  notVotingTotal?: number;
}

/**
 * House roll call vote from list endpoint
 * Structure from /house-vote/{congress}/{session} endpoint
 */
export type HouseRollCallVote = {
  congress: number;
  identifier: number;
  legislationNumber?: string;
  legislationType?: string;
  legislationUrl?: string;
  /** Present when the vote is on an amendment, e.g. "HAMDT" (one of AMENDMENT_TYPES, uppercase) */
  amendmentType?: string;
  amendmentNumber?: string;
  /** e.g. "Austin Scott of Georgia Amendment" */
  amendmentAuthor?: string;
  result: string;
  rollCallNumber: number;
  sessionNumber: number;
  sourceDataURL: string;
  startDate: string;
  updateDate: string;
  url: string;
  voteType: string;
}

/**
 * Detailed house roll call vote from detail endpoint
 * Structure from /house-vote/{congress}/{session}/{rollCallNumber} endpoint
 * Contains complete vote information including party totals
 */
export type HouseRollCallVoteDetails = {
  congress: number;
  identifier: number;
  sessionNumber: number;
  rollCallNumber: number;
  startDate: string;
  updateDate: string;
  voteQuestion: string;
  voteType: string;
  result: string;
  sourceDataURL: string;
  legislationType?: string;
  legislationNumber?: string;
  legislationUrl?: string;
  /** Present when the vote is on an amendment, e.g. "HAMDT" (one of AMENDMENT_TYPES, uppercase) */
  amendmentType?: string;
  amendmentNumber?: string;
  /** e.g. "Austin Scott of Georgia Amendment" */
  amendmentAuthor?: string;
  votePartyTotal: HouseVotePartyTotal[];
}

/**
 * House vote member from members endpoint
 * Structure from /house-vote/{congress}/{session}/{rollCallNumber}/members endpoint
 */
export type HouseVoteMember = {
  bioguideID: string;
  firstName: string;
  lastName: string;
  voteCast: string;
  voteParty: string;
  voteState: string;
}

/**
 * House vote member votes wrapper from members endpoint
 * Contains metadata and array of member votes
 */
export type HouseVoteMemberVotes = {
  congress: number;
  identifier: number;
  legislationNumber: string;
  legislationType: string;
  legislationUrl: string;
  result: string;
  results: HouseVoteMember[];
  rollCallNumber: number;
  sessionNumber: number;
  sourceDataURL: string;
  startDate: string;
  updateDate: string;
  voteQuestion: string;
  voteType: string;
}

// ===== BILLS TYPES =====

// Common recorded vote structure used in both actions and bill summaries
export type RecordedVote = {
  id?: string;
  chamber: string;
  congress: number;
  date: string;
  rollNumber: number;
  sessionNumber: number;
  url: string;
}

export type BillAction = {
  actionCode?: string;
  actionDate: string;
  text: string;
  type?: string;
  actionTime?: string;
  committees?: Array<{
    name: string;
    systemCode: string;
    url: string;
  }>;
  /** Treaty and nomination actions name one committee here instead of `committees` */
  committee?: {
    name: string;
    systemCode: string;
    url: string;
  };
  recordedVotes?: RecordedVote[];
  sourceSystem?: {
    code?: string | number;
    name: string;
  };
}

export type BillLatestAction = {
  actionDate: string;
  actionTime?: string;
  text: string;
  actionCode?: string;
}

export type BillSubject = {
  name: string;
  updateDate?: string;
}

export type BillPolicyArea = {
  name: string;
  updateDate?: string;
}

export type BillSponsor = {
  bioguideId: string;
  district?: number;
  firstName: string;
  fullName: string;
  lastName: string;
  middleName?: string;
  party: string;
  state: string;
  url: string;
}

export type BillCosponsor = {
  bioguideId: string;
  district?: number;
  firstName: string;
  fullName: string;
  lastName: string;
  middleName?: string;
  party: string;
  sponsorshipDate: string;
  sponsorshipWithdrawnDate?: string;
  state: string;
  url: string;
}

export type BillCommittee = {
  name: string;
  systemCode: string;
  url: string;
  activities?: Array<{
    date: string;
    name: string;
  }>;
  subcommittees?: Array<{
    name: string;
    systemCode: string;
    url: string;
    activities?: Array<{
      date: string;
      name: string;
    }>;
  }>;
}

export type BillLaw = {
  number: string;
  type: string;
}

export type BillRelationship = {
  identifiedBy: string;
  type: string;
}

export type BillRelatedBill = {
  congress: number;
  latestAction?: BillLatestAction;
  number: string;
  relationshipDetails?: BillRelationship[];
  title: string;
  type: string;
  url: string;
}

export type BillAmendment = {
  congress: number;
  latestAction?: BillLatestAction;
  number: string;
  purpose: string;
  type: string;
  url: string;
}

export type BillTitle = {
  title: string;
  titleType: string;
  titleTypeCode: number;
  updateDate?: string;
  billTextVersionCode?: string;
  billTextVersionName?: string;
  chamberCode?: string;
  chamberName?: string;
}

export type BillSummary = {
  actionDate: string;
  actionDesc: string;
  text: string;
  updateDate?: string;
  versionCode: string;
}

// ===== AMENDMENTS TYPES =====

/** A bill or amendment that an amendment amends */
export type AmendedItem = {
  congress: number;
  number: string;
  originChamber?: string;
  originChamberCode?: string;
  title?: string;
  type: string;
  updateDateIncludingText?: string;
  url: string;
}

/** An amendment's sponsor: a bill sponsor's fields, without district or middle name */
export type AmendmentSponsor = Pick<BillSponsor, 'bioguideId' | 'firstName' | 'fullName' | 'lastName' | 'party' | 'state' | 'url'>;

/** /amendment/{congress}/{type}/{number} */
export type AmendmentDetail = {
  actions?: { count: number; url: string };
  amendedAmendment?: AmendedItem;
  amendedBill?: AmendedItem;
  amendmentsToAmendment?: { count: number; url: string };
  chamber?: string;
  congress: number;
  cosponsors?: { count: number; countIncludingWithdrawnCosponsors?: number; url: string };
  description?: string;
  latestAction?: BillLatestAction & { links?: Array<{ name: string; url: string }> };
  number: string;
  onBehalfOfSponsor?: Array<AmendmentSponsor & { type: string }>;
  proposedDate?: string;
  purpose?: string;
  sponsors?: AmendmentSponsor[];
  submittedDate?: string;
  textVersions?: { count: number; url: string };
  /** e.g. "SAMDT" (one of AMENDMENT_TYPES, uppercase) */
  type: string;
  updateDate: string;
}

// ===== TREATIES TYPES =====

/** Row of the /treaty/{congress} list */
export type TreatyInfo = {
  congressConsidered?: number | null;
  congressReceived: number;
  number: number;
  parts?: Record<string, unknown>;
  /** "" or a letter, for treaties split into parts */
  suffix: string;
  topic?: string;
  transmittedDate?: string;
  updateDate: string;
  url: string;
}

/** /treaty/{congress}/{number}[/{suffix}]: one entry per part */
export type TreatyDetail = Omit<TreatyInfo, 'url'> & {
  actions?: { count: number; url: string };
  countriesParties?: Array<{ name: string }>;
  inForceDate?: string | null;
  indexTerms?: Array<{ name: string }>;
  oldNumber?: string | null;
  oldNumberDisplayName?: string | null;
  relatedDocs?: Array<Record<string, unknown>>;
  resolutionText?: string | null;
  titles?: TreatyTitle[];
}

export type TreatyTitle = {
  title: string;
  titleType: string;
}

// ===== CONGRESS TYPES =====

export type CongressSession = {
  chamber: string;
  endDate?: string;
  number: number;
  startDate: string;
  type: string;
}

/** /congress/current */
export type CongressInfo = {
  endYear: string;
  name: string;
  number: number;
  sessions: CongressSession[];
  startYear: string;
  updateDate: string;
  url: string;
}

// Bill types as a const array for iteration and type derivation
export const BILL_TYPES = ['hr', 's', 'hjres', 'sjres', 'hconres', 'sconres', 'hres', 'sres'] as const;
export type BillType = typeof BILL_TYPES[number];
export type BillTypeUpper = Uppercase<BillType>;
// Union type for backwards compatibility (accepts both lowercase and uppercase)
export type BillTypes = BillType | BillTypeUpper;
// Amendment types as a const array, as Congress.gov writes them in paths (/amendment/{congress}/{type}/{n})
export const AMENDMENT_TYPES = ['samdt', 'hamdt', 'suamdt'] as const;
export type AmendmentType = typeof AMENDMENT_TYPES[number];
export type AmendmentTypeUpper = Uppercase<AmendmentType>;
// Accepts both cases, like BillTypes
export type AmendmentTypes = AmendmentType | AmendmentTypeUpper;
/** Chamber, lowercase (paths and stored files) */
export type Chamber = 'house' | 'senate';
export type Chambers = Chamber | 'House' | 'Senate';
export type ChamberCodes = 'h' | 's' | 'H' | 'S';

export type BaseBillSummary = {
  congress: number;
  number: string;
  type: BillTypes;
  title: string;
  summary?: string;
  latestAction?: BillLatestAction;
  originChamber: Chambers;
  originChamberCode: ChamberCodes;
  url?: string;
  introducedDate?: string;
  updateDate?: string;
}

export type BillActionSummary = {
  count?: number;
  url?: string;
}
// Extended bill summary interface - contains additional fields that may be present
/**
 * Link to a sub-list of a record (`/bill/.../cosponsors` and similar):
 * Congress.gov gives the count and the URL, not the items.
 */
export type CongressApiLink = {
  count: number;
  countIncludingWithdrawnCosponsors?: number;
  url: string;
}

/** /bill/{congress}/{type}/{number}: sub-lists come as links (checked against the real response) */
export type ExtendedBillSummary = BaseBillSummary & {
  constitutionalAuthorityStatementText?: string;
  legislationUrl?: string;
  updateDateIncludingText?: string;
  policyArea?: BillPolicyArea;
  subjects?: CongressApiLink;
  sponsors?: Array<BillSponsor & { isByRequest?: string }>;
  actions?: BillActionSummary;
  cosponsors?: CongressApiLink;
  committees?: CongressApiLink;
  committeeReports?: Array<{
    citation: string;
    url: string;
  }>;
  relatedBills?: CongressApiLink;
  amendments?: CongressApiLink;
  summaries?: CongressApiLink;
  titles?: CongressApiLink;
  textVersions?: CongressApiLink;
  cboCostEstimates?: Array<{
    description: string;
    pubDate: string;
    title: string;
    url: string;
  }>;
  laws?: BillLaw[];
  notes?: Array<{
    text: string;
  }>;
}

// ===== HOUSE VOTES API RESPONSE TYPES =====

export type HouseVoteListResponse = {
  houseRollCallVotes: HouseRollCallVote[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

export type HouseVoteResponse = {
  houseRollCallVote: HouseRollCallVoteDetails;
  request: CongressApiRequest;
}

export type HouseMembersResponse = {
  houseRollCallVoteMemberVotes: HouseVoteMemberVotes;
  request: CongressApiRequest;
}

// ===== BILLS API RESPONSE TYPES =====

export type BillResponse = {
  bill: ExtendedBillSummary;
  request?: CongressApiRequest;
}

export type BillActionsResponse = {
  actions: BillAction[];
  pagination?: CongressApiPagination;
  request?: CongressApiRequest;
}

export type BillListResponse = {
  bills: BaseBillSummary[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

export type BillTitlesResponse = {
  titles: BillTitle[];
  pagination?: CongressApiPagination;
  request?: CongressApiRequest;
}

// ===== MEMBERS API RESPONSE TYPES =====

export type MemberResponse = {
  member: MemberInfo;
  request?: CongressApiRequest;
}

export type MemberListInfo = {
  bioguideId: string;
  depiction?: { imageUrl: string };
  district?: number;
  name: string;
  partyName: string;
  state: string;
  terms: { item: number }[];
  updateDate: string;
  url: string;
}

export type MemberListResponse = {
  members: MemberListInfo[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

// ===== MEMBER LEGISLATION RESPONSE TYPES =====

export type SponsoredLegislationItem = {
  congress: number;
  latestAction?: BillLatestAction;
  number: string;
  policyArea?: { name: string };
  title: string;
  type: string;
  url: string;
  introducedDate?: string;
  updateDate?: string;
}

export type SponsoredLegislationResponse = {
  sponsoredLegislation: SponsoredLegislationItem[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

export type CosponsoredLegislationItem = {
  congress: number;
  latestAction?: BillLatestAction;
  number: string;
  policyArea?: { name: string };
  title: string;
  type: string;
  url: string;
  cosponsorshipDate?: string;
  cosponsorshipWithdrawnDate?: string;
  updateDate?: string;
}

export type CosponsoredLegislationResponse = {
  cosponsoredLegislation: CosponsoredLegislationItem[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

// ===== COMMITTEES API RESPONSE TYPES =====

export type CommitteeListResponse = {
  committees: CommitteeInfo[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

// ===== BILL DETAIL LIST RESPONSE TYPES =====

export type BillSummariesResponse = {
  summaries: BillSummary[];
  pagination?: CongressApiPagination;
  request?: CongressApiRequest;
}

export type BillRelatedBillsResponse = {
  relatedBills: BillRelatedBill[];
  pagination?: CongressApiPagination;
  request?: CongressApiRequest;
}

// ===== AMENDMENTS, TREATIES, CONGRESS API RESPONSE TYPES =====

export type AmendmentResponse = {
  amendment: AmendmentDetail;
  request?: CongressApiRequest;
}

/** /{bill|amendment|nomination|treaty}/.../actions: every subject's actions share BillAction's shape */
export type ActionsResponse = BillActionsResponse;

export type TreatyResponse = {
  /** An array even for a treaty with no parts */
  treaty: TreatyDetail[];
  request?: CongressApiRequest;
}

export type TreatyListResponse = {
  treaties: TreatyInfo[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

export type CongressResponse = {
  congress: CongressInfo;
  request?: CongressApiRequest;
}

// ===== NOMINATIONS API RESPONSE TYPES =====

export type NominationListResponse = {
  nominations: NominationInfo[];
  pagination: CongressApiPagination;
  request: CongressApiRequest;
}

export type NominationResponse = {
  nomination: NominationDetail;
  request?: CongressApiRequest;
}

// ===== ERROR RESPONSE TYPES =====

export type CongressApiError = {
  error: string;
  message?: string;
  request?: {
    [key: string]: string;
  };
}

// ===== UTILITY RESPONSE TYPES =====

// export type CongressApiResponse<T> = T | CongressApiError;
