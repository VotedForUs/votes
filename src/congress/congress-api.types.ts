/**
 * TypeScript types for Congress.gov domain objects
 * These types represent business domain entities that extend or combine API response types
 */
import { SenateRollCallVoteCount, SenateRollCallVoteXml } from "./congress-raw-files.types.js";

import {
  ExtendedBillSummary,
  BillAction,
  MemberInfo,
  CommitteeInfo,
  NominationInfo,
  HouseVotePartyTotal,
  RecordedVote,
  BillActionSummary,
  BillTitle,
  BillLatestAction,
  BillLaw,
  BillRelationship,
  BillSummary,
  HouseRollCallVoteDetails,
  AmendmentDetail,
  Nominee,
  TreatyInfo,
  TreatyTitle,
  Chamber,
  SourceRef,
} from "../api-congress-gov/abstract-api.types.js";

// ===== DOMAIN-SPECIFIC TYPES =====
// These are types that combine or extend API types for business logic

/**
 * How the chamber acted. Only "roll-call" has per-member positions.
 */
export type VoteRecordType = "roll-call" | "unanimous-consent" | "voice";

/**
 * A recorded roll-call cast. Synthetic codes ("UC", "vv") are not casts.
 */
export type VoteCast = "Yea" | "Nay" | "Present" | "Not Voting";

/**
 * Chamber vote results mapped by bioguide ID.
 * Key: bioguideId, Value: {@link VoteCast}
 */
export type ChamberVote = {
  [bioguideId: string]: VoteCast;
}

/**
 * Collection of chamber votes for a bill
 */
export type BillChamberVotes = {
  houseVotes?: ChamberVote[];
  senateVotes?: ChamberVote[];
}

/** Normalized vote outcome: passed or rejected */
export type VoteResult = "passed" | "rejected";

/** Bill lifecycle state derived from latestAction.text (and related data). */
export type BillState = "becameLaw" | "inProgress" | "rejected";

/**
 * Extended vote data from House recorded vote
 * Returned by fetchHouseVotesForRecordedVote
 */
export type HouseVoteData = {
  votes: ChamberVote;
  result: VoteResult;
  votePartyTotal?: HouseVotePartyTotal[];
  voteUrl: string;
  question: string;
  recordType: VoteRecordType;
  /** Bioguide ids serving in the acting chamber on the action date. Non-roll-call only. */
  membersAtAction?: string[];
}

/**
 * Extended vote data from Senate XML
 * Returned by fetchSenateVotesForRecordedVote
 */
export type SenateVoteData = {
  votes: ChamberVote;
  result: VoteResult;
  senateCount?: SenateRollCallVoteCount;
  votePartyTotal?: HouseVotePartyTotal[];
  voteUrl: string;
  question: string;
  recordType: VoteRecordType;
  /** Bioguide ids serving in the acting chamber on the action date. Non-roll-call only. */
  membersAtAction?: string[];
}

export type RecordedVoteWithVotes = RecordedVote & {
  /** Unique identifier: {congress}-{billType}-{billNumber}-{index} where index 0 is the oldest vote */
  id?: string;
  /** 1-based vote index (oldest vote = 1) */
  voteNumber?: number;
  votes?: ChamberVote;
  result?: VoteResult;
  // Senate-specific fields
  senateCount?: SenateRollCallVoteCount;
  // House-specific fields
  votePartyTotal?: HouseVotePartyTotal[];
  // Common fields
  voteUrl?: string;
  question?: string;
  /** How the chamber acted. Present on every vote after populateRecordedVotes. */
  recordType?: VoteRecordType;
  /** Bioguide ids serving in the acting chamber on the action date. Non-roll-call only. */
  membersAtAction?: string[];
}

/**
 * Parameters for populating recorded votes with IDs
 */
export type PopulateRecordedVotesParams = {
  /** Congressional term (e.g., 119) */
  congress: number;
  /** Bill type (e.g., "HR", "S") */
  billType: string;
  /** Bill number (e.g., "1", "2") */
  billNumber: string;
}

export type BillActionWithVotes = BillAction & {
  recordedVotes?: RecordedVoteWithVotes[];
}

export type ExtendedBillAction = BillActionSummary & {
  actions: BillActionWithVotes[];
}

export type BillTitlesData = {
  titles: BillTitle[];
}

export type BillWithActions = Omit<ExtendedBillSummary, "titles" | "actions"> & {
  id: string;
  actions: ExtendedBillAction;
  titles?: BillTitlesData;
  /** Date of the most recent action (ISO date string). Set by the votes package. */
  lastActionDate?: string;
  /** Date of the most recent recorded vote on the bill (ISO date string). Set by the votes package. */
  lastRecordedVoteDate?: string;
};

// ===== UTILITY TYPES =====

export type CongressApiConfig = {
  baseUrl: string;
  apiKey: string;
  format: 'json' | 'xml';
  timeout?: number;
}


// ===== v3: vote and subject files (written to disk) =====
// Each field that comes from the record is typed from the raw API type it is
// copied from (Pick / indexed access), so the source of every field is visible.

/** What a vote decides about. */
export type SubjectType = "bill" | "amendment" | "nomination" | "treaty";

/** A reference from a vote to the record it is about. */
export type SubjectRef = {
  type: SubjectType;
  /** Subject id, e.g. `119-hr-530`, `119-samdt-3937`, `119-pn-1272-16`, `119-treaty-5` */
  id: string;
};

/** Normalised category of an official cast; the mapping is fixed (`castCategory`), never decided per vote. */
export type CastCategory = "affirmative" | "negative" | "present" | "notVoting";

/** Counts by cast category. */
export type CategoryCounts = {
  affirmative: number;
  negative: number;
  present: number;
  notVoting: number;
};

/** Fields every vote file has. */
export type VoteFileBase = {
  /** Vote id (see `ids.ts`) */
  id: string;
  congress: number;
  chamber: Chamber;
  kind: VoteRecordType;
  /** What the vote is about; several when one vote decides several measures */
  subjects: SubjectRef[];
  sources: SourceRef[];
  /** Starts at 1; bumped when an official source changes after first write */
  revision: number;
};

/**
 * A recorded (roll-call) vote. Positions hold bioguide ids grouped by the
 * official cast text, verbatim ("Aye" stays "Aye").
 */
export type RollCallVoteFile = VoteFileBase & {
  kind: "roll-call";
  session: number;
  rollNumber: number;
  /** When the vote started (ISO 8601 with offset) */
  date: string;
  /** Short question, e.g. "On the Motion to Proceed" */
  question: string;
  /** Senate long question, e.g. "On the Motion to Proceed S.J.Res. 197" */
  questionText?: SenateRollCallVoteXml["roll_call_vote"]["vote_question_text"];
  /** Official result, verbatim */
  result: string;
  /** Senate result with tally, e.g. "Motion to Proceed Rejected (48-51)" */
  resultText?: SenateRollCallVoteXml["roll_call_vote"]["vote_result_text"];
  /** Normalised from `result` */
  outcome: VoteResult;
  /** House vote type ("Yea-and-Nay", "2/3 Recorded Vote", …) */
  voteType?: HouseRollCallVoteDetails["voteType"];
  /** Senate majority requirement ("1/2", "3/5", …) */
  majorityRequired?: SenateRollCallVoteXml["roll_call_vote"]["majority_requirement"];
  /** Official totals by category, from the source named in `officialCountsSource` */
  officialCounts: CategoryCounts;
  officialCountsSource: "senate-count" | "house-vote-party-total";
  /** Totals by party code */
  partyCounts: {
    /** `official`: published per-party totals. `derived-from-positions`: counted from each member's recorded party label */
    source: "official" | "derived-from-positions";
    parties: Record<string, CategoryCounts>;
  };
  /** Bioguide ids grouped by official cast, each array sorted */
  positions: Record<string, string[]>;
  /** Senate tie broken by the Vice President; never a member position */
  tieBreaker?: { by: string; cast: string } | null;
  /** House amendment author line when the vote is on an amendment */
  amendmentAuthor?: HouseRollCallVoteDetails["amendmentAuthor"];
  /** The source's own last-modified stamp (House `updateDate`, Senate `modify_date`), used to detect corrections */
  sourceUpdated?: string;
};

/**
 * A voice or unanimous-consent vote, copied from the action that records it.
 * No member list: every voting member seated in the chamber on `date` (see
 * the roster) has status `noRecordedObjection`.
 */
export type UnrecordedVoteFile = VoteFileBase & {
  kind: "voice" | "unanimous-consent";
  /** Action date (YYYY-MM-DD) */
  date: BillAction["actionDate"];
  time?: BillAction["actionTime"];
  /** The action that records the vote, verbatim */
  actionText: BillAction["text"];
  actionCode?: BillAction["actionCode"];
  /** Normalised from `actionText` */
  outcome: VoteResult;
  memberStatus: "noRecordedObjection";
};

/** Any vote file. */
export type VoteFile = RollCallVoteFile | UnrecordedVoteFile;

/** One entry in a subject's merged timeline: one action, however many reports of it. */
export type TimelineEntry = Pick<BillAction, "actionDate" | "actionTime" | "text"> & {
  /** Who acted; null when the record does not say */
  actor: "House" | "Senate" | "President" | null;
  /** Votes taken at this action */
  voteIds: string[];
};

/** Last vote in each chamber on a measure that reached the President. */
export type FinalVotes = {
  house?: string;
  senate?: string;
};

/** A subject's latest action. */
export type LatestAction = Pick<BillLatestAction, "actionDate" | "text">;

/**
 * A bill or resolution. `title`, `introducedDate` and `updateDate` are
 * `BaseBillSummary`'s fields, copied; they are not typed with `Pick` because
 * `BaseBillSummary.type` (`BillTypes`, derived from `BILL_TYPES`) cannot be
 * turned into a Zod schema, which would drop this type from `types.zod.ts`.
 */
export type BillFile = {
  /** e.g. `119-hr-530` */
  id: string;
  title: string;
  introducedDate?: string;
  updateDate?: string;
  congress: number;
  /** Lowercase Congress.gov bill type */
  type: string;
  number: number;
  /** Every title Congress.gov lists */
  titles: Array<Pick<BillTitle, "title" | "titleType" | "chamberName" | "billTextVersionCode">>;
  originChamber?: Chamber;
  /** Sponsor bioguide id */
  sponsor?: string;
  policyArea?: string;
  /** CRS summaries, oldest version first; `text` is Congress.gov's HTML */
  crsSummaries: BillSummary[];
  relatedBills: Array<{ id: string; relationships: BillRelationship[] }>;
  laws: BillLaw[];
  latestAction?: LatestAction;
  status: BillState;
  timeline: TimelineEntry[];
  finalVotes: FinalVotes;
  /** Every vote on this bill, oldest first */
  voteIds: string[];
  sources: SourceRef[];
};

/** An amendment. */
export type AmendmentFile = Pick<AmendmentDetail, "purpose" | "description" | "updateDate"> & {
  /** e.g. `119-samdt-3937` */
  id: string;
  congress: number;
  /** `samdt` | `hamdt` | `suamdt` */
  type: string;
  number: number;
  chamber?: Chamber;
  sponsor?: string;
  /** What it amends: a bill or another amendment */
  amends?: SubjectRef;
  latestAction?: LatestAction;
  timeline: TimelineEntry[];
  voteIds: string[];
  sources: SourceRef[];
};

/** A nomination's status, from its latest action. */
export type NominationStatus = "confirmed" | "returned" | "withdrawn" | "failed" | "pending";

/** A nomination (or one part of a split nomination). */
export type NominationFile = Pick<NominationInfo, "citation" | "description" | "organization" | "receivedDate" | "updateDate"> & {
  /** e.g. `119-pn-1272-16` */
  id: string;
  congress: number;
  number: number;
  part?: string;
  nominees: Array<Pick<Nominee, "positionTitle" | "organization" | "nomineeCount" | "introText">>;
  latestAction?: LatestAction;
  status: NominationStatus;
  isCivilian?: boolean;
  timeline: TimelineEntry[];
  voteIds: string[];
  sources: SourceRef[];
};

/** A treaty. */
export type TreatyFile = Pick<TreatyInfo, "topic" | "updateDate"> & {
  /** e.g. `119-treaty-5` */
  id: string;
  congress: number;
  number: number;
  suffix?: string;
  titles: TreatyTitle[];
  transmittedDate?: string;
  timeline: TimelineEntry[];
  voteIds: string[];
  sources: SourceRef[];
};

/** Any subject file. */
export type SubjectFile = BillFile | AmendmentFile | NominationFile | TreatyFile;
