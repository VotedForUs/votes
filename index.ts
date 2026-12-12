// Main exports for @votedforus/votes package

// Core classes
export { Legislators } from './src/legislators/legislators.js';
export { CongressApi, getBillState, isBillRejectedOrDead, isVotePassed } from './src/congress/congress-api.js';

// Utility classes
export { XmlUtils } from './src/utils/xml-utils.js';
export { YamlUtils } from './src/utils/yaml-utils.js';

// Vote-first (v3) records: ids, builders' helpers, checks and the sync
export { rollCallVoteId, unrecordedVoteId, parseVoteId, billId, amendmentId, nominationId, treatyId, subjectTypeOfId } from './src/congress/ids.js';
export { castCategory, outcomeOf } from './src/congress/vote-normalize.js';
export { runChecks, formatChecks } from './src/congress/checks.js';
export { RosterIndex } from './src/legislators/roster.js';
export { votesSync } from './src/cli/votes-sync.js';

export {
  LEGISLATORS_CURRENT_URL,
  LEGISLATORS_SOCIAL_URL
} from './src/legislators/legislators.js';

// Type exports
export type {
  // Legislator types
  Legislator,
  LegislatorBio,
  LegislatorId,
} from './src/legislators/legislators.types.js';

export type {
  // Base API types
  MemberInfo,
  MemberTerm,
  BaseBillSummary,
  ExtendedBillSummary,
  BillAction,
  BillLatestAction,
  CommitteeInfo,
  NominationInfo,
  HouseRollCallVote,
  HouseVoteMember,
  HouseVoteMemberVotes,
  BillSubject,
  BillPolicyArea,
  BillSponsor,
  BillCosponsor,
  BillCommittee,
  BillRelatedBill,
  BillAmendment,
  RecordedVote,
} from './src/api-congress-gov/abstract-api.types.js';

export type {
  // Congress domain types
  BillWithActions,
  BillState,
  ChamberVote,
  BillChamberVotes,
  VoteCast,
  VoteRecordType,
} from './src/congress/congress-api.types.js';
// Changelog utilities
export { generateChangeSummary, buildMarkdown } from './src/cli/changelog.js';
export type {
  ChangelogEntry,
  RawChange,
  GenerateChangeSummaryOptions,
  BuildMarkdownOptions,
} from './src/cli/changelog.types.js';
