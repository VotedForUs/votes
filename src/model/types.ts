/**
 * The stored data model (spec: "VotedFor.Us vote data spec (v2, vote-first)").
 *
 * One file per record. Votes are the primary record; subjects (bills,
 * amendments, nominations, treaties), rosters and legislators are described
 * once and referenced by id. Nothing here is inferred or characterised: every
 * field is either the official record, verbatim, or a documented
 * normalisation stored beside it.
 *
 * Every type in this file is part of the public API: it is written to disk,
 * read by the site, and turned into Zod schemas (`@votedforus/votes/zod`).
 */

/** Chamber of Congress. */
export type Chamber = "house" | "senate";

/**
 * One official document a record was built from.
 * Anyone can fetch `url` and compare the body's SHA-256 with `sha256`.
 */
export interface SourceRef {
  /** The document's URL, without any API key */
  url: string;
  /** When the body was retrieved (ISO 8601, UTC) */
  retrieved: string;
  /** Hex SHA-256 of the response body as received */
  sha256: string;
}

/** What a vote decides about. */
export type SubjectType = "bill" | "amendment" | "nomination" | "treaty";

/** A reference from a vote to the record it is about. */
export interface SubjectRef {
  type: SubjectType;
  /** Subject id, e.g. `119-hr-530`, `119-samdt-3937`, `119-pn-1272-16`, `119-treaty-5` */
  id: string;
}

/** Kind of vote. */
export type VoteKind = "roll-call" | "voice" | "unanimous-consent";

/**
 * Normalised category of an official cast. The mapping is fixed and documented
 * (see `castCategory`), never decided per vote.
 */
export type CastCategory = "affirmative" | "negative" | "present" | "notVoting";

/** Counts by cast category. */
export interface CategoryCounts {
  affirmative: number;
  negative: number;
  present: number;
  notVoting: number;
}

/** Normalised outcome, stored beside the verbatim result text. */
export type VoteOutcome = "passed" | "rejected";

/** Fields every vote file has. */
interface VoteFileBase {
  /** Vote id (see `src/model/ids.ts`) */
  id: string;
  congress: number;
  chamber: Chamber;
  kind: VoteKind;
  /** What the vote is about; several when one vote decides several measures */
  subjects: SubjectRef[];
  sources: SourceRef[];
  /** Starts at 1; bumped when an official source changes after first write */
  revision: number;
}

/**
 * A recorded (roll-call) vote. Positions hold bioguide ids grouped by the
 * official cast text, verbatim (`"Aye"` stays `"Aye"`).
 */
export interface RollCallVoteFile extends VoteFileBase {
  kind: "roll-call";
  session: number;
  rollNumber: number;
  /** When the vote started (ISO 8601 with offset) */
  date: string;
  /** Short question, e.g. "On the Motion to Proceed" */
  question: string;
  /** Long question when the source gives one, e.g. "On the Motion to Proceed S.J.Res. 197" */
  questionText?: string;
  /** Official result, verbatim, e.g. "Motion to Proceed Rejected" */
  result: string;
  /** Official result with tally when the source gives one, e.g. "Motion to Proceed Rejected (48-51)" */
  resultText?: string;
  /** Normalised from `result` */
  outcome: VoteOutcome;
  /** House vote type ("Yea-and-Nay", "2/3 Recorded Vote", …) */
  voteType?: string;
  /** Senate majority requirement ("1/2", "3/5", …) */
  majorityRequired?: string;
  /** Official totals by category, from the source named in `officialCountsSource` */
  officialCounts: CategoryCounts;
  /** Where `officialCounts` came from */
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
  amendmentAuthor?: string;
  /** The source's own last-modified stamp (House `updateDate`, Senate `modify_date`), used to detect corrections */
  sourceUpdated?: string;
}

/**
 * A voice or unanimous-consent vote. No member list: every voting member seated
 * in the chamber on `date` (see the roster) has status `noRecordedObjection`.
 */
export interface UnrecordedVoteFile extends VoteFileBase {
  kind: "voice" | "unanimous-consent";
  /** Action date (YYYY-MM-DD) */
  date: string;
  /** Action time when the chamber recorded one (HH:MM:SS) */
  time?: string;
  /** The action that records the vote, verbatim */
  actionText: string;
  actionCode?: string;
  /** Normalised from `actionText` */
  outcome: VoteOutcome;
  memberStatus: "noRecordedObjection";
}

/** Any vote file. */
export type VoteFile = RollCallVoteFile | UnrecordedVoteFile;

/** One continuous stretch of one member in one seat with one party. */
export interface Seat {
  bioguide: string;
  /** Two-letter state or territory code */
  state: string;
  /** House district (0 = at-large) */
  district?: number;
  /** Senate LIS member id */
  lis?: string;
  /** Senate class (1, 2, 3) */
  senateClass?: number;
  /** Party code (D, R, I, …) */
  party: string;
  /** First day in this seat with this party (YYYY-MM-DD) */
  start: string;
  /** Last day in this seat with this party, within the Congress (YYYY-MM-DD) */
  end: string;
  /** False for House delegates and the Resident Commissioner */
  votingMember: boolean;
}

/** Who held each seat of one chamber during one Congress. */
export interface RosterFile {
  congress: number;
  chamber: Chamber;
  /** Inclusive date range of the Congress */
  congressStart: string;
  congressEnd: string;
  /** Sorted by bioguide, then start */
  seats: Seat[];
  sources: SourceRef[];
}

/** One entry in a bill's (or other subject's) merged timeline. */
export interface TimelineEntry {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM:SS when the chamber recorded one */
  time?: string;
  /** Who acted; null when the record does not say */
  actor: "House" | "Senate" | "President" | null;
  text: string;
  /** Votes taken at this action */
  voteIds: string[];
}

/** Last vote in each chamber on a measure that reached the President. */
export interface FinalVotes {
  house?: string;
  senate?: string;
}

/** Bill or resolution status, from laws and the latest action. */
export type BillStatus = "becameLaw" | "rejected" | "inProgress";

/** A bill or resolution. */
export interface BillFile {
  /** e.g. `119-hr-530` */
  id: string;
  congress: number;
  /** Lowercase Congress.gov bill type */
  type: string;
  number: number;
  /** Congress.gov display title */
  title: string;
  /** Every title Congress.gov lists */
  titles: Array<{ title: string; titleType: string; chamber?: string; versionCode?: string }>;
  introducedDate?: string;
  originChamber?: Chamber;
  /** Sponsor bioguide id */
  sponsor?: string;
  policyArea?: string;
  /** CRS summaries, oldest version first; `text` is Congress.gov's HTML */
  crsSummaries: Array<{ versionCode: string; actionDate: string; actionDesc: string; text: string; updateDate?: string }>;
  relatedBills: Array<{ id: string; relationships: Array<{ type: string; identifiedBy: string }> }>;
  laws: Array<{ type: string; number: string }>;
  latestAction?: { date: string; text: string };
  status: BillStatus;
  timeline: TimelineEntry[];
  finalVotes: FinalVotes;
  /** Every vote on this bill, oldest first */
  voteIds: string[];
  updateDate?: string;
  sources: SourceRef[];
}

/** An amendment. */
export interface AmendmentFile {
  /** e.g. `119-samdt-3937` */
  id: string;
  congress: number;
  /** `samdt` | `hamdt` | `suamdt` */
  type: string;
  number: number;
  chamber?: Chamber;
  purpose?: string;
  description?: string;
  sponsor?: string;
  /** What it amends: a bill or another amendment */
  amends?: SubjectRef;
  latestAction?: { date: string; text: string };
  timeline: TimelineEntry[];
  voteIds: string[];
  updateDate?: string;
  sources: SourceRef[];
}

/** A nomination (or one part of a split nomination). */
export interface NominationFile {
  /** e.g. `119-pn-1272-16` */
  id: string;
  congress: number;
  number: number;
  part?: string;
  /** e.g. "PN1272-16" */
  citation: string;
  description: string;
  organization?: string;
  nominees: Array<{ positionTitle?: string; organization?: string; nomineeCount?: number; introText?: string }>;
  receivedDate?: string;
  latestAction?: { date: string; text: string };
  status: "confirmed" | "returned" | "withdrawn" | "failed" | "pending";
  isCivilian?: boolean;
  timeline: TimelineEntry[];
  voteIds: string[];
  updateDate?: string;
  sources: SourceRef[];
}

/** A treaty. */
export interface TreatyFile {
  /** e.g. `119-treaty-5` */
  id: string;
  congress: number;
  number: number;
  suffix?: string;
  topic?: string;
  titles: string[];
  transmittedDate?: string;
  latestAction?: { date: string; text: string };
  timeline: TimelineEntry[];
  voteIds: string[];
  updateDate?: string;
  sources: SourceRef[];
}

/** Any subject file. */
export type SubjectFile = BillFile | AmendmentFile | NominationFile | TreatyFile;

/** One member of Congress, in one shape. */
export interface LegislatorFile {
  bioguide: string;
  displayName: string;
  firstName?: string;
  lastName: string;
  /** "lastname firstname …", lowercase, accents folded: files a member under their surname */
  sortName: string;
  /** Other names a member goes by (nickname, first name) that `displayName` does not contain */
  knownAs: string[];
  /** Latest chamber */
  chamber: Chamber;
  state: string;
  district?: number;
  /** Latest party code */
  party: string;
  partyHistory: Array<{ party: string; start: string; end?: string }>;
  lis?: string;
  /** Serving today, per Congress.gov */
  current: boolean;
  portrait: {
    /** Site-relative path of the downloaded image, or null when none was downloaded */
    file: string | null;
    sourceUrl?: string;
    attribution?: string;
  };
  officialWebsiteUrl?: string;
  ids?: Record<string, string | number>;
  sources: SourceRef[];
}
