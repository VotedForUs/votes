import * as fs from "fs";
import * as path from "path";
import { Legislators } from "../legislators/legislators.js";
import { Legislator } from "../legislators/legislators.types.js";
import { YamlUtils } from "../utils/yaml-utils.js";
import { XmlUtils } from "../utils/xml-utils.js";
import { getCacheFilePath, readCacheFile } from "../utils/fetchUtils.js";
import type { SenateRollCallVoteXml, SenateRollCallVoteMember } from "./congress-raw-files.types.js";
import type { HouseVotePartyTotal } from "../api-congress-gov/abstract-api.types.js";
import { BillWithActions, ChamberVote, BillActionWithVotes, SenateVoteData, HouseVoteData, PopulateRecordedVotesParams, RecordedVoteWithVotes, VoteCast, VoteResult, BillState } from "./congress-api.types.js";
import { ACTION_CODES } from "./constants.js";
import { BillAction, BillLatestAction, RecordedVote, BaseBillSummary, ExtendedBillSummary, BillTitle, BillListResponse } from "../api-congress-gov/abstract-api.types.js";
import { getBillState } from "./bill-state.js";
import type { AmendmentTypes, BillTitle as RawBillTitle, HouseRollCallVote, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import { XmlUnavailableError } from "../utils/xml-utils.js";
import type { SenateVoteMenuXml } from "./congress-raw-files.types.js";
import type { RollCallVoteFile, SubjectRef } from "./congress-api.types.js";
import { billId, nominationId, treatyId } from "./ids.js";
import { buildHouseRollCall, buildSenateRollCall, houseRecordParties, isSenateVoteXml, parseSenateMenu, senateMenuUrl, senateVoteUrl, type SenateBuild, type SenateMenuEntry } from "./roll-calls.js";
import type { RawSubject } from "./subjects.js";


/**
 * Compute lastActionDate and lastRecordedVoteDate from a bill's actions.
 * Exported for use by build-from-cache in bills CLI.
 */
export function computeBillDateFields(actions: BillActionWithVotes[]): { lastActionDate?: string; lastRecordedVoteDate?: string } {
  let lastActionDate: string | undefined;
  let lastRecordedVoteDate: string | undefined;
  for (const action of actions) {
    if (action.actionDate) {
      if (!lastActionDate || action.actionDate > lastActionDate) {
        lastActionDate = action.actionDate;
      }
    }
    for (const vote of action.recordedVotes ?? []) {
      const d = vote.date ?? action.actionDate;
      if (d && (!lastRecordedVoteDate || d > lastRecordedVoteDate)) {
        lastRecordedVoteDate = d;
      }
    }
  }
  return { lastActionDate, lastRecordedVoteDate };
}

/**
 * Returns true if the action should be kept when filtering out Library of Congress actions.
 * Keep all non-LoC actions; keep LoC actions only when type is President or BecameLaw.
 */
export function shouldKeepAction(
  action: { sourceSystem?: { name?: string }; type?: string }
): boolean {
  if (action.sourceSystem?.name !== "Library of Congress") return true;
  const t = action.type?.toLowerCase();
  return t === "president" || t === "becamelaw";
}

/**
 * The fields of a bill action that vote detection reads. Accepts raw API/cache actions.
 */
export type VoteDetectableAction = {
  text?: string;
  type?: string;
  sourceSystem?: { name?: string };
  recordedVotes?: unknown[];
};

/**
 * True for a Senate passage "without amendment by unanimous consent". No roll call exists;
 * the action becomes a synthetic recorded vote with recordType "unanimous-consent".
 *
 * @param action Bill action (raw API or cached)
 * @returns Whether the action is a Senate UC passage
 */
export function isSenateUnanimousConsentPass(action: VoteDetectableAction): boolean {
  if (!shouldKeepAction(action) || !action.text) return false;
  const t = action.text.toLowerCase();
  const hasUnanimousConsent = t.includes("without amendment by unanimous consent");
  const hasSenatePass =
    t.includes("passed senate") ||
    (t.includes("passed") && action.sourceSystem?.name === "Senate");
  return hasUnanimousConsent && hasSenatePass;
}

/**
 * True for a House Floor passage "without objection" (e.g. "On passage Passed without objection").
 * Non-passage "without objection" actions (motion to reconsider laid on the table) do not count.
 *
 * @param action Bill action (raw API or cached)
 * @returns Whether the action is a House UC passage
 */
export function isHouseUnanimousConsentPass(action: VoteDetectableAction): boolean {
  if (!shouldKeepAction(action) || !action.text) return false;
  const sourceName = (action.sourceSystem?.name ?? "").toLowerCase();
  if (!sourceName.startsWith("house")) return false;
  if ((action.type ?? "").toLowerCase() !== "floor") return false;
  const t = action.text.toLowerCase();
  if (!t.includes("without objection")) return false;
  if (!/\bon passage\b/.test(t)) return false;
  return t.includes("passed") || t.includes("agreed");
}

/** Phrases that mean a voice vote was superseded by a demand for a recorded vote. */
const VOICE_VOTE_DEMANDED_PHRASES = [
  "demanded the yeas and nays",
  "demanded a recorded vote",
  "demanded yeas and nays",
] as const;

/**
 * True for a Floor action decided by voice vote (passed, rejected, agreed, prevailed) where no
 * recorded vote was demanded. Becomes a synthetic recorded vote with recordType "voice".
 *
 * @param action Bill action (raw API or cached)
 * @returns Whether the action is a chamber voice vote
 */
export function isVoiceVoteChamberVote(action: VoteDetectableAction): boolean {
  if (!shouldKeepAction(action) || !action.text) return false;
  const t = action.text.toLowerCase();
  if ((action.type ?? "").toLowerCase() !== "floor" || !t.includes("voice vote")) return false;
  if (VOICE_VOTE_DEMANDED_PHRASES.some((phrase) => t.includes(phrase))) return false;
  return t.includes("passed") || t.includes("rejected") || t.includes("agreed") || t.includes("prevailed");
}

/**
 * The single definition of "this action is a recorded vote": a roll call listed in
 * `recordedVotes`, a Senate or House unanimous-consent passage, or a voice vote.
 * Library of Congress actions never count (see {@link shouldKeepAction}).
 *
 * Used by `CongressApi` when fetching and by `vfu build-from-cache` when scanning the cache;
 * the two must agree or bills are dropped. Changing it can renumber vote ids.
 *
 * @param action Bill action (raw API or cached)
 * @returns Whether the action is a recorded vote
 */
export function actionHasRecordedVote(action: VoteDetectableAction): boolean {
  if (!shouldKeepAction(action)) return false;
  if (isSenateUnanimousConsentPass(action)) return true;
  if (isHouseUnanimousConsentPass(action)) return true;
  if (isVoiceVoteChamberVote(action)) return true;
  return Array.isArray(action.recordedVotes) && action.recordedVotes.length > 0;
}

/** Latest actions of a House bill that has only been introduced and referred within the House. */
const HOUSE_INTRODUCTION_REFERRALS = [
  "Referred to the House Committee",
  "Referred to the Committee",
  "Referred to the Subcommittee",
] as const;

/** Latest action of a Senate bill or joint resolution that has only been introduced and referred. */
const SENATE_INTRODUCTION_REFERRALS = ["Read twice and referred to the Committee"] as const;

/**
 * True when the bill list row shows a bill still at introduction in its **origin** chamber
 * (introduced and referred to committee, nothing since), so it cannot have a floor vote yet and
 * its actions need not be fetched.
 *
 * A bill received from the other chamber ("Received in the Senate and Read twice and referred…",
 * or a Senate bill "Referred to the House Committee…") has already passed a floor vote and is
 * never skipped. Rows without `originChamber` are never skipped.
 *
 * @param bill Bill list row (`originChamber`, `latestAction.text`)
 * @returns Whether the bill can be skipped without fetching its actions
 */
export function isAwaitingFirstFloorAction(bill: {
  originChamber?: string;
  latestAction?: { text?: string };
}): boolean {
  const text = bill.latestAction?.text ?? "";
  if (bill.originChamber === "House") {
    return HOUSE_INTRODUCTION_REFERRALS.some((prefix) => text.startsWith(prefix));
  }
  if (bill.originChamber === "Senate") {
    return SENATE_INTRODUCTION_REFERRALS.some((prefix) => text.startsWith(prefix));
  }
  return false;
}

export { getBillState };

/**
 * Returns true if the bill's latest action indicates it was rejected or is dead (no longer in progress).
 * Convenience for getBillState(bill) === "rejected".
 */
export function isBillRejectedOrDead(bill: { latestAction?: { text?: string } }): boolean {
  return getBillState(bill) === "rejected";
}

/**
 * Returns true if the vote result indicates the measure passed.
 * Accepts normalized VoteResult ("passed" | "rejected") or raw API result strings.
 */
export function isVotePassed(result: VoteResult | string | undefined): boolean {
  if (result == null || String(result).trim() === "") return false;
  const r = String(result).toLowerCase();
  if (r === "passed") return true;
  if (r === "rejected") return false;
  return /pass|agree|yea|adopted|approved/.test(r) && !/reject|fail|nay|disagree/.test(r);
}

/**
 * CongressApi class that combines Congress.gov API functionality with legislator data
 * Extends Legislators which provides both API access and legislator management
 */
export class CongressApi extends Legislators {
  private fsModule: typeof fs;

  constructor(
    congressionalTerm: number = 119,
    fetchFunction: typeof fetch = fetch,
    cacheDir?: string,
    yamlUtils: typeof YamlUtils = YamlUtils,
    fsModule: typeof fs = fs,
    xmlUtils: typeof XmlUtils = XmlUtils,
    skipCache: boolean = false,
  ) {
    super(congressionalTerm, fetchFunction, cacheDir, yamlUtils, fsModule, xmlUtils, skipCache);
    this.fsModule = fsModule;
  }

  /**
   * Maps a raw feed cast string onto {@link VoteCast}. Unknown values become Not Voting.
   *
   * @param raw Cast text from House or Senate feeds
   * @returns One of the four recorded casts
   */
  private normalizeVoteCast(raw: string): VoteCast {
    const v = (raw ?? "").trim().toLowerCase();
    if (v === "yea" || v === "aye") return "Yea";
    if (v === "nay" || v === "no") return "Nay";
    if (v === "present") return "Present";
    if (v === "not voting" || v === "absent" || v === "notvoting") return "Not Voting";
    if (v.length > 0 && v !== "uc" && v !== "vv") {
      console.warn(`Unrecognized vote cast "${raw}"; treating as Not Voting`);
    }
    return "Not Voting";
  }

  /**
   * Copies builder output onto a recorded vote without writing fabricated totals.
   *
   * @param recordedVote Vote being populated
   * @param data House or Senate builder result
   */
  private applyVoteDataToRecordedVote(
    recordedVote: RecordedVoteWithVotes,
    data: HouseVoteData | SenateVoteData
  ): void {
    recordedVote.votes = data.votes;
    recordedVote.result = data.result;
    recordedVote.voteUrl = data.voteUrl;
    recordedVote.question = data.question;
    recordedVote.recordType = data.recordType;
    if (data.membersAtAction) {
      recordedVote.membersAtAction = data.membersAtAction;
    }
    if (data.votePartyTotal) {
      recordedVote.votePartyTotal = data.votePartyTotal;
    }
    if ("senateCount" in data && data.senateCount) {
      recordedVote.senateCount = data.senateCount;
    }
  }

  /**
   * Bioguide ids for the acting chamber on the action date.
   *
   * @param chamber Acting chamber
   * @param asOfDate ISO date (YYYY-MM-DD)
   * @returns Membership list, not positions
   */
  private membersAtActionFor(chamber: "Senate" | "House", asOfDate: string): string[] {
    const members = chamber === "Senate"
      ? this.getSenateBioguideIdsWithParty(asOfDate)
      : this.getHouseBioguideIdsWithParty(asOfDate);
    return members.map((member) => member.bioguideId);
  }

  /**
   * Normalize raw API vote result text to "passed" or "rejected" using regex.
   * Matches "pass" (e.g. Passed, Passed by Unanimous Consent, Agreed to) -> "passed"; otherwise "rejected".
   */
  normalizeVoteResult(rawResult: string): VoteResult {
    const s = (rawResult ?? "").trim();
    return /pass|agreed|confirmed/i.test(s) ? "passed" : "rejected";
  }

  /** @see isSenateUnanimousConsentPass */
  private isSenateUnanimousConsentPass(action: BillAction): boolean {
    return isSenateUnanimousConsentPass(action);
  }

  /** @see isHouseUnanimousConsentPass */
  private isHouseUnanimousConsentPass(action: BillAction): boolean {
    return isHouseUnanimousConsentPass(action);
  }

  /** @see isVoiceVoteChamberVote */
  private isVoiceVoteChamberVote(action: BillAction): boolean {
    return isVoiceVoteChamberVote(action);
  }

  /** @see actionHasRecordedVote */
  private hasRecordedVotes(action: BillAction): boolean {
    return actionHasRecordedVote(action);
  }

  /**
   * Derive passed/rejected from voice vote action text (e.g. "noes had prevailed" -> rejected).
   */
  private voiceVoteResultFromText(text: string): VoteResult {
    const t = (text ?? "").toLowerCase();
    if (t.includes("rejected") || t.includes("noes had prevailed") || t.includes("noes prevailed")) {
      return "rejected";
    }
    return "passed";
  }

  /**
   * Build votePartyTotal array from Senate roll call members (same shape as House).
   * Groups by party and counts vote_cast (Yea, Nay, Present, Not Voting).
   */
  private buildSenateVotePartyTotals(members: SenateRollCallVoteMember[]): HouseVotePartyTotal[] {
    const byParty = new Map<string, { yea: number; nay: number; present: number; notVoting: number }>();
    for (const m of members) {
      const party = m.party ?? 'Unknown';
      if (!byParty.has(party)) {
        byParty.set(party, { yea: 0, nay: 0, present: 0, notVoting: 0 });
      }
      const totals = byParty.get(party)!;
      const v = (m.vote_cast ?? '').toLowerCase();
      if (v === 'yea') totals.yea += 1;
      else if (v === 'nay') totals.nay += 1;
      else if (v === 'present') totals.present += 1;
      else totals.notVoting += 1;
    }
    return Array.from(byParty.entries()).map(([voteParty, totals]) => ({
      voteParty,
      yeaTotal: totals.yea,
      nayTotal: totals.nay,
      presentTotal: totals.present,
      notVotingTotal: totals.notVoting,
    }));
  }

  /**
   * Build a BillWithActions object from bill response, actions, and titles
   * @param billResponse - The bill info response
   * @param actions - Array of bill actions (already filtered/populated as needed)
   * @param titlesResponse - Optional titles response
   * @returns BillWithActions object
   */
  private buildBillWithActions(
    billResponse: { bill: ExtendedBillSummary },
    actions: BillActionWithVotes[],
    titlesResponse?: { titles: BillTitle[] }
  ): BillWithActions {
    const billId = `${billResponse.bill.congress}-${billResponse.bill.type}-${billResponse.bill.number}`;
    const { lastActionDate, lastRecordedVoteDate } = computeBillDateFields(actions);
    const fallbackLastActionDate = billResponse.bill.latestAction?.actionDate;
    const first = actions[0];
    const apiLatest = billResponse.bill.latestAction;
    const latestAction =
      first != null && apiLatest?.actionDate != null && apiLatest.actionDate >= first.actionDate
        ? apiLatest
        : first != null
          ? { actionDate: first.actionDate, actionTime: first.actionTime, text: first.text, actionCode: first.actionCode }
          : apiLatest;
    return {
      ...billResponse.bill,
      id: billId,
      actions: {
        ...billResponse.bill.actions,
        actions,
      },
      titles: titlesResponse?.titles ? { titles: titlesResponse.titles } : undefined,
      lastActionDate: lastActionDate ?? fallbackLastActionDate,
      lastRecordedVoteDate,
      ...(latestAction != null && { latestAction }),
    };
  }

  /**
   * Drops bills that are still at introduction in their origin chamber (see
   * {@link isAwaitingFirstFloorAction}) so their actions are not fetched.
   * @param bills - Bill list rows
   * @returns Bills that may have recorded votes
   */
  private preFilterBillsByLatestAction(bills: BaseBillSummary[]): BaseBillSummary[] {
    return bills.filter((bill) => !isAwaitingFirstFloorAction(bill));
  }

  /**
   * Fetch house votes for a recorded vote
   * @param recordedVote - The recorded vote information
   * @returns Promise resolving to HouseVoteData object or undefined
   */
  private async fetchHouseVotesForRecordedVote(recordedVote: RecordedVote): Promise<HouseVoteData | undefined> {
    try {
      if (recordedVote.chamber.toLowerCase() !== 'house') {
        return undefined;
      }

      // Fetch both members and vote details
      const [members, houseRollCallVote] = await Promise.all([
        this.fetchHouseVoteMembers(
          recordedVote.congress,
          recordedVote.sessionNumber,
          recordedVote.rollNumber
        ),
        this.fetchHouseVoteDetails(
          recordedVote.congress,
          recordedVote.sessionNumber,
          recordedVote.rollNumber
        )
      ]);

      // Convert to ChamberVote format (bioguideId -> vote)
      const chamberVote: ChamberVote = {};
      for (const member of members) {
        chamberVote[member.bioguideID] = this.normalizeVoteCast(member.voteCast);
      }

      return {
        votes: chamberVote,
        result: this.normalizeVoteResult(houseRollCallVote.result),
        votePartyTotal: houseRollCallVote.votePartyTotal,
        voteUrl: houseRollCallVote.sourceDataURL,
        question: houseRollCallVote.voteQuestion,
        recordType: "roll-call",
      };
    } catch (error) {
      console.warn(`Error fetching house votes for roll ${recordedVote.rollNumber}:`, error);
      return undefined;
    }
  }

  /**
   * Fetch senate votes for a recorded vote from senate.gov XML
   * @param recordedVote - The recorded vote information
   * @returns Promise resolving to SenateVoteData object or undefined
   */
  private async fetchSenateVotesForRecordedVote(recordedVote: RecordedVote): Promise<SenateVoteData | undefined> {
    try {
      if (recordedVote.chamber.toLowerCase() !== 'senate') {
        return undefined;
      }

      // Parse URL to extract cache path components
      // Example URL: https://www.senate.gov/legislative/LIS/roll_call_votes/vote1191/vote_119_1_00372.xml
      const url = recordedVote.url;
      const match = url.match(/roll_call_votes\/(.+)$/);
      if (!match) {
        console.warn(`Could not parse senate vote URL: ${url}`);
        return undefined;
      }

      // Extract path after roll_call_votes/ (e.g., "vote1191/vote_119_1_00372.xml")
      const pathAfterRollCallVotes = match[1];
      const pathParts = pathAfterRollCallVotes.split('/');
      
      // Extract vote directory (e.g., "vote1191") and filename (e.g., "vote_119_1_00372.xml")
      const voteDirectory = pathParts.length > 1 ? pathParts[0] : '';
      const filename = pathParts[pathParts.length - 1];

      // Construct cache directory path
      const cacheDir = path.join(this.getCacheDir(), 'senate', 'roll_call_votes', voteDirectory);

      // Download and parse XML
      const xmlResult = await this.xmlUtils.downloadXml<SenateRollCallVoteXml>({
        url,
        cacheDir,
        cacheFilename: filename,
        parseXml: true,
        useCache: true,
      });

      // Extract members from XML structure
      const rollCallVote = xmlResult.data.roll_call_vote;
      if (!rollCallVote?.members?.member) {
        console.warn(`No members found in senate vote XML for roll ${recordedVote.rollNumber}`);
        return undefined;
      }

      const members = XmlUtils.toArray(rollCallVote.members.member);

      // Convert to ChamberVote format (bioguideId -> vote)
      const chamberVote: ChamberVote = {};
      
      for (const member of members) {
        if (member.lis_member_id && member.vote_cast) {
          const lisMemberId = member.lis_member_id;
          const bioguideId = this.bioguideIdFromLisMemberId(lisMemberId);
          
          if (bioguideId) {
            chamberVote[bioguideId] = this.normalizeVoteCast(member.vote_cast);
          } else {
            // This should not happen if legislators data is complete
            console.error(`ERROR: Could not find bioguide ID for LIS member ID: ${lisMemberId} in roll ${recordedVote.rollNumber}`);
          }
        }
      }

      const votePartyTotal = this.buildSenateVotePartyTotals(members);
      // Return extended vote data
      // Note: fast-xml-parser represents the actual XML structure without wrapping in arrays
      return {
        votes: chamberVote,
        result: this.normalizeVoteResult(rollCallVote.vote_result || ''),
        senateCount: rollCallVote.count || { yeas: '', nays: '', present: '', absent: '' },
        votePartyTotal,
        voteUrl: recordedVote.url,
        question: rollCallVote.vote_question_text || '',
        recordType: "roll-call",
      };
    } catch (error) {
      console.warn(`Error fetching senate votes for roll ${recordedVote.rollNumber}:`, error);
      return undefined;
    }
  }

  /**
   * Build vote data for a chamber pass by unanimous consent / without objection (no roll call).
   * Publishes membership at the action date; does not invent per-member casts or tallies.
   * Uses raw legislator data only so build-from-cache never calls getLegislator/API.
   *
   * @param action The chamber Floor action representing the UC pass
   * @param params Bill identification used to build the canonical voteUrl
   * @param chamber Which chamber the UC pass is from
   * @returns SenateVoteData for Senate; HouseVoteData for House
   */
  private async buildUnanimousConsentVoteData(
    action: BillAction,
    params: PopulateRecordedVotesParams,
    chamber: "Senate" | "House"
  ): Promise<SenateVoteData | HouseVoteData> {
    await this.ensureInitialized();
    const asOfDate = action.actionDate ?? new Date().toISOString().slice(0, 10);
    const voteUrl = `https://www.congress.gov/bill/${params.congress}th-congress/${params.billType.toLowerCase()}/${params.billNumber}`;
    return {
      votes: {},
      result: this.normalizeVoteResult("Passed by Unanimous Consent"),
      voteUrl,
      question: "Pass with Unanimous Consent",
      recordType: "unanimous-consent",
      membersAtAction: this.membersAtActionFor(chamber, asOfDate),
    };
  }

  /**
   * Build vote data for a voice-vote chamber vote (House or Senate).
   * Publishes membership at the action date; does not invent per-member casts or tallies.
   * Uses raw legislator data only so build-from-cache never calls getLegislator/API.
   *
   * @param action The floor action that carried by voice vote
   * @param params Bill identification used to build the canonical voteUrl
   * @returns SenateVoteData for Senate; HouseVoteData for House
   */
  private async buildVoiceVoteVoteData(
    action: BillAction,
    params: PopulateRecordedVotesParams
  ): Promise<SenateVoteData | HouseVoteData> {
    await this.ensureInitialized();
    const asOfDate = action.actionDate ?? new Date().toISOString().slice(0, 10);
    const chamberName = (action.sourceSystem?.name ?? "").toLowerCase();
    const chamber: "Senate" | "House" = chamberName === "senate" ? "Senate" : "House";
    const voteUrl = `https://www.congress.gov/bill/${params.congress}th-congress/${params.billType.toLowerCase()}/${params.billNumber}`;
    return {
      votes: {},
      result: this.voiceVoteResultFromText(action.text ?? ""),
      voteUrl,
      question: "Voice Vote",
      recordType: "voice",
      membersAtAction: this.membersAtActionFor(chamber, asOfDate),
    };
  }

  /**
   * Find the latest chamber vote action from a list of actions
   * @param actions - Array of bill actions
   * @returns The latest chamber vote action or undefined
   */
  private findLatestChamberVoteAction(actions: BillAction[]): BillAction | undefined {
    const chamberVoteActions = actions.filter(action => 
      this.hasRecordedVotes(action)
    );

    if (chamberVoteActions.length === 0) {
      return undefined;
    }

    // Sort by date (newest first) and return the latest
    return chamberVoteActions.sort((a, b) => 
      new Date(b.actionDate).getTime() - new Date(a.actionDate).getTime()
    )[0];
  }

  /**
   * Get complete bill information including all actions
   * Combines bill data with all actions from Congress.gov API
   * @param billType - The type of bill (e.g., "HR", "S", "HJRES", "SJRES")
   * @param billNumber - The bill number
   * @param includeActions - 'all' to include all actions, 'votes' to include only actions with recorded votes, 'none' to return BaseBillSummary (default: 'all')
   * @param includeVotes - When true, include the votes for each action (default: false)
   * @returns Promise resolving to bill data with actions array or undefined if not found
   */
  async getBill(
    billType: string,
    billNumber: string,
    includeActions: 'all' | 'votes' | 'none' = 'all',
    includeVotes: boolean = false,
  ): Promise<BillWithActions | undefined> {
    await this.ensureInitialized();

    
    // If includeActions is 'none', just return basic bill info without actions
    if (includeActions === 'none') {
      try {
        const [billResponse, titlesResponse] = await Promise.all([
          this.fetchBillInfo(billType, billNumber),
          this.fetchBillTitles(billType, billNumber),
        ]);
        if (!billResponse?.bill) {
          return undefined;
        }
        // Return as BaseBillSummary with titles
        return {
          ...billResponse.bill,
          titles: titlesResponse?.titles ? { titles: titlesResponse.titles } : undefined,
        } as any;
      } catch (error) {
        console.warn(
          `Error fetching bill data for ${billType} ${billNumber}:`,
          error,
        );
        return undefined;
      }
    }

    try {
      // Fetch bill info, actions, and titles in parallel
      const [billResponse, actionsResponse, titlesResponse] = await Promise.all([
        this.fetchBillInfo(billType, billNumber),
        this.fetchBillActions(billType, billNumber),
        this.fetchBillTitles(billType, billNumber),
      ]);

      if (!billResponse?.bill) {
        return undefined;
      }

      // Get all actions: exclude Library of Congress except President/BecameLaw, then filter by includeActions
      const allActions = actionsResponse?.actions || [];
      const nonLoCActions = allActions.filter(
        (a): a is BillActionWithVotes => shouldKeepAction(a)
      );
      let actions: BillActionWithVotes[] = includeActions === 'votes'
        ? nonLoCActions.filter(action => this.hasRecordedVotes(action))
        : nonLoCActions;

      // Populate vote details if requested
      if (includeVotes) {
        actions = await this.populateRecordedVotes(actions, {
          congress: this.congressionalTerm,
          billType,
          billNumber,
        });
      }

      return this.buildBillWithActions(billResponse, actions, titlesResponse);
    } catch (error) {
      console.warn(
        `Error fetching complete bill data for ${billType} ${billNumber}:`,
        error,
      );
      return undefined;
    }
  }

  /**
   * Populates vote details (House and Senate) for all recorded votes in the given actions
   * Also assigns unique IDs to each recorded vote in reverse chronological order
   * (index 0 is oldest, so new actions added later won't change existing IDs)
   * @param actions - Array of bill actions with potential recorded votes
   * @param params - Optional bill identification for generating vote IDs
   * @returns Promise resolving to the same actions array with vote details populated
   */
  async populateRecordedVotes(
    actions: BillActionWithVotes[],
    params?: PopulateRecordedVotesParams
  ): Promise<BillActionWithVotes[]> {
    await this.ensureInitialized();

    // Exclude Library of Congress actions except President/BecameLaw (callers may pass raw API/cache data)
    const filteredActions = actions.filter(
      (a): a is BillActionWithVotes => shouldKeepAction(a)
    );

    const congress = params?.congress ?? this.congressionalTerm;

    // Inject synthetic recorded votes for unanimous consent (House or Senate) and voice vote (House or Senate)
    if (params) {
      const buildSyntheticRecordedVote = (chamber: "House" | "Senate", action: BillActionWithVotes): RecordedVoteWithVotes => ({
        chamber,
        congress,
        date: action.actionDate,
        rollNumber: 0,
        sessionNumber: 0,
        url: "",
      } as RecordedVoteWithVotes);
      for (const action of filteredActions) {
        if (action.recordedVotes && action.recordedVotes.length > 0) continue;
        if (this.isSenateUnanimousConsentPass(action)) {
          action.recordedVotes = [buildSyntheticRecordedVote("Senate", action)];
        } else if (this.isHouseUnanimousConsentPass(action)) {
          action.recordedVotes = [buildSyntheticRecordedVote("House", action)];
        } else if (this.isVoiceVoteChamberVote(action)) {
          const sourceName = (action.sourceSystem?.name ?? "").toLowerCase();
          const chamber = sourceName.startsWith("house") ? "House" : "Senate";
          action.recordedVotes = [buildSyntheticRecordedVote(chamber, action)];
        }
      }
    }

    // Collect all recorded votes with their action context for ID assignment
    const allRecordedVotes: { action: BillActionWithVotes; vote: RecordedVoteWithVotes }[] = [];

    for (const action of filteredActions) {
      if (action.recordedVotes) {
        for (const recordedVote of action.recordedVotes) {
          allRecordedVotes.push({ action, vote: recordedVote });

          if (recordedVote.chamber.toLowerCase() === "house") {
            const isUnanimousConsent = !recordedVote.url && params && this.isHouseUnanimousConsentPass(action);
            const isVoiceVote = !recordedVote.url && params && this.isVoiceVoteChamberVote(action);
            const houseVoteData = isUnanimousConsent
              ? (await this.buildUnanimousConsentVoteData(action, params!, "House")) as HouseVoteData
              : isVoiceVote
                ? (await this.buildVoiceVoteVoteData(action, params!)) as HouseVoteData
                : await this.fetchHouseVotesForRecordedVote(recordedVote);
            if (houseVoteData) {
              this.applyVoteDataToRecordedVote(recordedVote, houseVoteData);
            }
          } else if (recordedVote.chamber.toLowerCase() === "senate") {
            const isUnanimousConsent =
              !recordedVote.url && params && this.isSenateUnanimousConsentPass(action);
            const isVoiceVote = !recordedVote.url && params && this.isVoiceVoteChamberVote(action);
            const senateVoteData = isUnanimousConsent
              ? (await this.buildUnanimousConsentVoteData(action, params, "Senate")) as SenateVoteData
              : isVoiceVote
                ? (await this.buildVoiceVoteVoteData(action, params)) as SenateVoteData
                : await this.fetchSenateVotesForRecordedVote(recordedVote);
            if (senateVoteData) {
              this.applyVoteDataToRecordedVote(recordedVote, senateVoteData);
            }
          }
        }
      }
    }
    
    // Assign IDs if params provided
    if (params) {
      // Reverse the array: API returns newest-first, so reverse gives oldest-first
      // Index 0 = oldest vote (last in original array from API)
      // This ensures new actions added later won't change existing IDs
      const reversedVotes = [...allRecordedVotes].reverse();
      
      // Assign IDs: 1-based, index 0 = oldest vote → id suffix 1
      reversedVotes.forEach((item, index) => {
        item.vote.id = `${params.congress}-${params.billType.toUpperCase()}-${params.billNumber}-${index + 1}`;
      });
    }

    return filteredActions;
  }

  /**
   * Creates a map of bill numbers to their updateDate values
   * @param bills - Array of bills to process
   * @returns Map of bill number to updateDate
   */
  private getBillUpdateDates(bills: BaseBillSummary[]): Map<string, string | undefined> {
    const updateDates = new Map<string, string | undefined>();
    for (const bill of bills) {
      updateDates.set(bill.number, bill.updateDate);
    }
    return updateDates;
  }

  /**
   * Reads the cached bill list for a specific endpoint
   * @param billType - Bill type (e.g., "HR", "S")
   * @param params - Query parameters used for the cache key
   * @returns Array of cached bills or null if no cache exists
   */
  private readCachedBillList(
    billType: string,
    params: Record<string, any>
  ): BaseBillSummary[] | null {
    const endpoint = `/bill/${this.congressionalTerm}/${billType.toLowerCase()}`;
    const cacheFilePath = getCacheFilePath(this.apiConfig.cacheDir, endpoint, params);
    const cached = readCacheFile<BillListResponse>(cacheFilePath, this.fsModule);
    return cached?.bills || null;
  }

  /**
   * Reads ALL cached bill list files for a bill type (across all pagination pages)
   * This is used for incremental updates to compare updateDates across all bills
   * @param billType - Bill type (e.g., "HR", "S")
   * @returns Array of all cached bills from all pages, or null if no cache exists
   */
  private readAllCachedBillLists(billType: string): BaseBillSummary[] | null {
    const cacheDir = path.join(this.apiConfig.cacheDir, 'bill', String(this.congressionalTerm));
    
    if (!this.fsModule.existsSync(cacheDir)) {
      return null;
    }

    const allBills: BaseBillSummary[] = [];
    const billTypePrefix = `${billType.toLowerCase()}_`;
    
    // Read all cached bill list files for this bill type
    const files = this.fsModule.readdirSync(cacheDir);
    for (const file of files) {
      if (file.startsWith(billTypePrefix) && file.endsWith('.json')) {
        const filePath = path.join(cacheDir, file);
        try {
          const content = this.fsModule.readFileSync(filePath, 'utf8');
          const cached = JSON.parse(content) as BillListResponse;
          if (cached?.bills && Array.isArray(cached.bills)) {
            allBills.push(...cached.bills);
          }
        } catch {
          // Skip invalid cache files
        }
      }
    }
    
    return allBills.length > 0 ? allBills : null;
  }

  /**
   * Fetches the list of all bills, handling pagination automatically
   * @param billType - Optional bill type to filter (e.g., "HR", "S")
   * @param params - Optional pagination parameters
   * @param forceRefresh - When true, bypass cache read but still write to cache (default: false)
   * @returns Promise resolving to array of BaseBillSummary
   */
  private async fetchAllBillsList(
    billType?: string,
    params?: {
      offset?: number;
      limit?: number;
      fromDateTime?: string;
      toDateTime?: string;
    },
    forceRefresh: boolean = false
  ): Promise<BaseBillSummary[]> {
    const {
      offset,
      limit,
      fromDateTime,
      toDateTime,
    } = params || {};

    // Temporarily set forceRefresh to bypass cache read but still write to cache
    const originalForceRefresh = this.apiConfig.forceRefresh;
    if (forceRefresh) {
      this.apiConfig.forceRefresh = true;
    }

    try {
      // Determine if we should fetch all pages (no offset/limit specified)
      const fetchAllPages = offset === undefined && limit === undefined;
      
      let allBills: BaseBillSummary[] = [];
      let currentOffset = offset || 0;
      const pageLimit = limit || 250; // Congress API default limit

      if (fetchAllPages) {
        // Fetch all pages
        let hasMore = true;
        while (hasMore) {
          const fetchParams = {
            offset: currentOffset,
            limit: pageLimit,
            fromDateTime,
            toDateTime,
          };

          const bills = billType
            ? await this.fetchBillsByType(this.congressionalTerm, billType, fetchParams)
            : await this.fetchBills(this.congressionalTerm, fetchParams);

          allBills = allBills.concat(bills);


          // Check if there are more pages
          // If we got fewer bills than the page limit, we've reached the end
          if (bills.length < pageLimit) {
            hasMore = false;
          } else {
            currentOffset += pageLimit;
          }
        }
      } else {
        // Fetch single page with specified pagination
        const fetchParams = {
          offset,
          limit,
          fromDateTime,
          toDateTime,
        };
        allBills = billType
          ? await this.fetchBillsByType(this.congressionalTerm, billType, fetchParams)
          : await this.fetchBills(this.congressionalTerm, fetchParams);
      }

      return allBills;
    } finally {
      // Restore original forceRefresh setting
      this.apiConfig.forceRefresh = originalForceRefresh;
    }
  }

  /**
   * Get all bills for the congressional term
   * @param billType - Optional bill type to filter bills (e.g., "HR", "S", "HJRES", "SJRES")
   * @param includeActions - 'all' to include all actions, 'votes' to include only actions with recorded votes, 'none' to return basic summaries (default: 'none')
   * @param includeVotes - When true, expand each bill with votes taken (default: false)
   * @param params - Optional parameters for pagination and filtering
   * @param params.offset - Pagination offset
   * @param params.limit - Pagination limit
   * @param params.fromDateTime - Filter bills from this date/time
   * @param params.toDateTime - Filter bills to this date/time
   * @returns Promise resolving to array of bill summaries or full bill details
   */
  async getBills(
    billType?: string,
    includeActions: 'all' | 'votes' | 'none' = 'none',
    includeVotes: boolean = false,
    params?: {
      offset?: number;
      limit?: number;
      fromDateTime?: string;
      toDateTime?: string;
    }
  ): Promise<(BaseBillSummary | BillWithActions)[]> {
    await this.ensureInitialized();

    try {
      const allBills = await this.fetchAllBillsList(billType, params);

      // If includeActions is not 'none', fetch full details for each bill
      if (includeActions !== 'none' || includeVotes) {
        const billsWithActions: BillWithActions[] = [];
        
        // Optimization: When only wanting bills with recorded votes,
        // fetch actions first to filter before fetching bill info + titles
        if (includeActions === 'votes') {
          
          for (const bill of allBills) {
            // Step 1: Fetch only actions for this bill
            const actionsResponse = await this.fetchBillActions(bill.type, bill.number);
            
            if (!actionsResponse?.actions) continue;
            
            // Step 2: Check if any actions have recorded votes
            const actionsWithVotes = actionsResponse.actions.filter(action => this.hasRecordedVotes(action));
            
            if (actionsWithVotes.length === 0) {
              // No recorded votes - skip this bill entirely (saves 2 API calls: bill info + titles)
              continue;
            }
            
            // Step 3: This bill has recorded votes - now fetch bill info and titles
            const [billResponse, titlesResponse] = await Promise.all([
              this.fetchBillInfo(bill.type, bill.number),
              this.fetchBillTitles(bill.type, bill.number),
            ]);
            
            if (!billResponse?.bill) continue;
            
            // Step 4: If includeVotes, fetch vote details for each recorded vote
            const actions = includeVotes 
              ? await this.populateRecordedVotes(actionsWithVotes, {
                  congress: this.congressionalTerm,
                  billType: bill.type,
                  billNumber: bill.number,
                })
              : actionsWithVotes;
            
            billsWithActions.push(this.buildBillWithActions(billResponse, actions, titlesResponse));
          }
        } else {
          // Standard fetch: get full bill details for all bills
          for (const bill of allBills) {
            const billWithActions = await this.getBill(bill.type, bill.number, includeActions, includeVotes);
            
            if (billWithActions) {
              billsWithActions.push(billWithActions);
            }
          }
        }
        
        return billsWithActions;
      }

      return allBills;
    } catch (error) {
      console.warn(
        `Error fetching bills${billType ? ` for type ${billType}` : ''}:`,
        error,
      );
      return [];
    }
  }

  /**
   * Path of the record of bill numbers known to have recorded votes, for one bill type.
   * Lives beside `memberUpdateDates-{congress}.json`, outside `bill/` so list-cache scans ignore it.
   */
  private knownVotedBillsPath(billType: string): string {
    return path.join(
      this.apiConfig.cacheDir,
      `billsWithVotes-${this.congressionalTerm}-${billType.toLowerCase()}.json`,
    );
  }

  /**
   * Reads the bill numbers (of one type) known from earlier runs to have recorded votes.
   * Recorded votes never disappear, so this only grows. `ensureOutputCoverage` backfills
   * missing output files from this set instead of from every bill on the list.
   *
   * @param billType Bill type (e.g. "HR")
   * @returns The set, or `null` when no record exists yet
   */
  private readKnownVotedBills(billType: string): Set<string> | null {
    const numbers = readCacheFile<string[]>(this.knownVotedBillsPath(billType), this.fsModule);
    return Array.isArray(numbers) ? new Set(numbers.map(String)) : null;
  }

  /**
   * Writes the record read by {@link readKnownVotedBills}. Skipped when caching is off.
   *
   * @param billType Bill type (e.g. "HR")
   * @param numbers Bill numbers known to have recorded votes
   */
  private writeKnownVotedBills(billType: string, numbers: Set<string>): void {
    if (this.apiConfig.skipCache) return;
    try {
      const filePath = this.knownVotedBillsPath(billType);
      this.fsModule.mkdirSync(path.dirname(filePath), { recursive: true });
      const sorted = [...numbers].sort((a, b) => Number(a) - Number(b));
      this.fsModule.writeFileSync(filePath, JSON.stringify(sorted, null, 2));
    } catch (error) {
      console.warn(`Failed to write known voted bills for ${billType}:`, error);
    }
  }

  /**
   * Get bills that have recorded votes, optimized to minimize API calls
   * Uses incremental updates to only process bills that have changed since last call
   * 
   * Optimization strategy:
   * 1. Read cached bill list to get previous updateDates
   * 2. Fetch fresh bill list (updates cache)
   * 3. Filter to bills with changed updateDate
   * 4. Pre-filter by latestAction.text to skip bills clearly without votes
   * 5. For remaining bills, fetch actions (1 call per bill)
   * 6. Only if actions have recorded votes, fetch bill info + titles (2 calls)
   * 
   * Note: When a bill has votes, ALL actions are returned (not just actions with votes),
   * but only actions with recorded votes will have vote details populated.
   *
   * **Source of truth for incrementals** is the **last Congress.gov bill list** cached under
   * `.cache/congress` (run-to-run), not committed `main` JSON. Optional `ensureOutputCoverage`
   * unions in any list bill whose output file is **missing** under `{outputDir}/bills/{term}/{type}/`
   * so a PR that never merged does not leave gaps on disk.
   *
   * @param billType - Bill type to filter (e.g., "HR", "S")
   * @param params - Optional pagination parameters
   * @param options - Optional `ensureOutputCoverage` to backfill missing JSON files on disk
   * @returns Promise resolving to array of bills with recorded votes (includes all actions)
   */
  async getBillsWithVotes(
    billType: string,
    params?: {
      offset?: number;
      limit?: number;
      fromDateTime?: string;
      toDateTime?: string;
    },
    options?: {
      /**
       * When set, bills known to have recorded votes whose `.json` is missing here are also
       * processed (backfill after a data PR that never merged). See {@link readKnownVotedBills}.
       */
      ensureOutputCoverage?: { outputDir: string; term: number };
    },
  ): Promise<BillWithActions[]> {
    await this.ensureInitialized();

    try {
      const knownVoted = this.readKnownVotedBills(billType);
      // Step 1: Read ALL cached bill list pages to get previous updateDates (API cache = prior run)
      const cachedBills = this.readAllCachedBillLists(billType);
      const previousUpdateDates = cachedBills ? this.getBillUpdateDates(cachedBills) : null;

      if (cachedBills) {
        console.log(`Reading cached bill list...`);
        console.log(`Found ${cachedBills.length} bills in previous cache (all pages)`);
      }

      // Step 2: Fetch fresh bills list from API (forceRefresh=true bypasses cache read but writes to cache)
      // This ensures subsequent calls will have the new updateDates to compare against
      console.log(`Fetching fresh bill list from API...`);
      const allBills = await this.fetchAllBillsList(billType, params, true);

      // Step 3: Filter to bills that have changed (incremental updates)
      let billsToProcess: BaseBillSummary[];
      if (previousUpdateDates) {
        billsToProcess = allBills.filter(bill => {
          const previousUpdateDate = previousUpdateDates.get(bill.number);
          // Process if: new bill OR updateDate changed
          return previousUpdateDate === undefined || previousUpdateDate !== bill.updateDate;
        });
        console.log(`Found ${allBills.length} bills, ${billsToProcess.length} updated since last check`);
      } else {
        billsToProcess = allBills;
        console.log(`Found ${allBills.length} bills (no previous cache)`);
      }

      const cov = options?.ensureOutputCoverage;
      const billRoot = cov
        ? path.join(cov.outputDir, "bills", String(cov.term), billType.toLowerCase())
        : undefined;
      const missingOnDisk = (b: BaseBillSummary): boolean =>
        !!billRoot && !this.fsModule.existsSync(path.join(billRoot, `${b.number}.json`));
      if (cov) {
        // Only bills known to have votes belong on disk. Without a record yet (first run),
        // fall back to every missing bill once; the record is written below.
        const backfill = allBills.filter(
          (b) => missingOnDisk(b) && (knownVoted === null || knownVoted.has(b.number)),
        );
        if (backfill.length > 0) {
          const byNumber = new Map(billsToProcess.map((b) => [b.number, b]));
          for (const b of backfill) {
            byNumber.set(b.number, b);
          }
          billsToProcess = Array.from(byNumber.values());
          console.log(
            `ensureOutputCoverage: added ${backfill.length} ${knownVoted === null ? "missing" : "voted but missing"} bills under ${billRoot}`,
          );
        }
      }

      // Record of bills known to have votes: previous record, plus (first run) files already on disk.
      // A first record is only started from a complete view (whole list, output dir known);
      // otherwise later runs would trust an incomplete set and skip backfills.
      const nextKnownVoted = new Set<string>(knownVoted ?? []);
      const wholeList = params?.offset === undefined && params?.limit === undefined;
      const canRecord = knownVoted !== null || (!!billRoot && wholeList);
      if (knownVoted === null && canRecord) {
        for (const b of allBills) {
          if (!missingOnDisk(b)) nextKnownVoted.add(b.number);
        }
      }
      const saveKnownVoted = (): void => {
        if (canRecord) this.writeKnownVotedBills(billType, nextKnownVoted);
      };

      if (billsToProcess.length === 0) {
        console.log(`No bills to process`);
        saveKnownVoted();
        return [];
      }

      console.log(`Processing ${billsToProcess.length} updated bills...`);

      // Step 4: Pre-filter by latestAction.text (saves API calls)
      const preFilteredBills = this.preFilterBillsByLatestAction(billsToProcess);

      // Step 5: For changed bills, fetch actions with forceRefresh to get latest data
      // We need to force-refresh because the individual bill cache may be stale even though
      // the bill list shows it has been updated
      const originalForceRefresh = this.apiConfig.forceRefresh;
      this.apiConfig.forceRefresh = true;
      
      const billsWithVotes: BillWithActions[] = [];

      try {
        for (const bill of preFilteredBills) {
          const actionsResponse = await this.fetchBillActions(bill.type, bill.number);
          if (!actionsResponse?.actions) continue;

          const allActions = actionsResponse.actions;
          const hasAnyVotes = allActions.some(action => this.hasRecordedVotes(action));
          if (!hasAnyVotes) continue;

          // Step 6: This bill has recorded votes - fetch bill info, titles, and populate vote details
          // All actions are returned, but only actions with recordedVotes get vote details populated
          const [billResponse, titlesResponse, populatedActions] = await Promise.all([
            this.fetchBillInfo(bill.type, bill.number),
            this.fetchBillTitles(bill.type, bill.number),
            this.populateRecordedVotes(allActions, {
              congress: this.congressionalTerm,
              billType: bill.type,
              billNumber: bill.number,
            }),
          ]);

          if (!billResponse?.bill) continue;

          billsWithVotes.push(this.buildBillWithActions(billResponse, populatedActions, titlesResponse));
          nextKnownVoted.add(bill.number);
        }
      } finally {
        // Restore original forceRefresh setting
        this.apiConfig.forceRefresh = originalForceRefresh;
      }

      saveKnownVoted();
      return billsWithVotes;
    } catch (error) {
      console.warn(
        `Error fetching bills with votes for type ${billType}:`,
        error,
      );
      return [];
    }
  }


  // ===== v3: vote-first records =====

  /** Retry policy for senate.gov, whose bot protection answers 403 for a few seconds under load. */
  private static readonly SENATE_RETRY = { attempts: 4 };

  /**
   * The current Congress number (Congress.gov `/congress/current`, cached 12 hours).
   *
   * @returns Congress number
   */
  async getCurrentCongressNumber(): Promise<number> {
    return (await this.fetchCurrentCongress()).number;
  }

  /**
   * A Senate session's vote menu (refreshed hourly; menus change as votes are taken).
   *
   * @param session Session number
   * @returns Entries (newest first) and provenance; no entries before the session's first vote
   */
  async getSenateVoteMenu(session: number): Promise<{ entries: SenateMenuEntry[]; source?: SourceRef }> {
    const url = senateMenuUrl(this.congressionalTerm, session);
    try {
      const result = await this.xmlUtils.downloadXml<SenateVoteMenuXml>({
        url,
        cacheDir: path.join(this.getCacheDir(), "senate", "roll_call_lists"),
        cacheFilename: `vote_menu_${this.congressionalTerm}_${session}.xml`,
        maxAgeMs: 3600 * 1000,
        parseXml: true,
        retry: CongressApi.SENATE_RETRY,
        accept: (body) => body.includes("<vote_summary"),
      });
      return { entries: parseSenateMenu(result.data), source: result.source };
    } catch (error) {
      if ((error as { status?: number }).status === 404 || error instanceof XmlUnavailableError) return { entries: [] };
      throw error;
    }
  }

  /**
   * One Senate roll call, as a vote file. Recorded votes are fixed once
   * published, so the XML is cached; pass `refresh` to re-check a recent vote
   * for a clerk correction.
   *
   * @param session Session number
   * @param voteNumber Roll-call number
   * @param options `refresh`: download again
   * @returns The vote, unresolved LIS ids and the record's party labels
   * @throws XmlUnavailableError when senate.gov has not published the vote yet
   */
  async getSenateRollCall(session: number, voteNumber: number, options: { refresh?: boolean } = {}): Promise<SenateBuild> {
    await this.ensureInitialized();
    const filename = `vote_${this.congressionalTerm}_${session}_${String(voteNumber).padStart(5, "0")}.xml`;
    const result = await this.xmlUtils.downloadXml<SenateRollCallVoteXml>({
      url: senateVoteUrl(this.congressionalTerm, session, voteNumber),
      cacheDir: path.join(this.getCacheDir(), "senate", "roll_call_votes", `vote${this.congressionalTerm}${session}`),
      cacheFilename: filename,
      ...(options.refresh ? { maxAgeMs: 0 } : {}),
      parseXml: true,
      retry: CongressApi.SENATE_RETRY,
      accept: isSenateVoteXml,
    });
    return buildSenateRollCall(result.data, result.source, (lis) => this.bioguideIdFromLisMemberId(lis));
  }

  /**
   * Every House roll call of a session (always a current copy of the list).
   *
   * @param session Session number
   * @returns List rows
   */
  async getHouseVoteList(session: number): Promise<HouseRollCallVote[]> {
    return this.fetchHouseVotes(this.congressionalTerm, session, { forceRefresh: true });
  }

  /**
   * One House roll call, as a vote file (item + members: two requests).
   *
   * @param session Session number
   * @param rollNumber Roll-call number
   * @param options `refresh`: re-fetch (a correction)
   * @returns The vote and the record's party labels
   */
  async getHouseRollCall(session: number, rollNumber: number, options: { refresh?: boolean } = {}): Promise<{ vote: RollCallVoteFile; recordParties: Record<string, string> }> {
    const overrides = options.refresh ? { forceRefresh: true } : undefined;
    const { result, sources } = await this.collectSources(async () => ({
      item: await this.fetchHouseVoteDetails(this.congressionalTerm, session, rollNumber, overrides),
      members: await this.fetchHouseVoteMembers(this.congressionalTerm, session, rollNumber, overrides),
    }));
    return { vote: buildHouseRollCall(result.item, result.members, sources), recordParties: houseRecordParties(result.members) };
  }

  /**
   * Congress.gov path of a subject.
   *
   * @param ref Subject
   * @returns e.g. `/bill/119/hr/530`, `/amendment/119/samdt/2307`, `/nomination/119/1272-16`, `/treaty/119/5`
   */
  subjectEndpoint(ref: SubjectRef): string {
    const m = ref.id.match(/^(\d+)-([a-z]+)-(.+)$/);
    if (!m) throw new Error(`Bad subject id ${ref.id}`);
    const [, congress, type, rest] = m;
    switch (ref.type) {
      case "bill":
        return `/bill/${congress}/${type}/${rest}`;
      case "amendment":
        return `/amendment/${congress}/${type}/${rest}`;
      case "nomination":
        return `/nomination/${congress}/${rest}`;
      case "treaty": {
        const [n, suffix] = rest.split("-");
        return `/treaty/${congress}/${n}${suffix ? `/${suffix.toUpperCase()}` : ""}`;
      }
    }
  }

  /**
   * A subject's actions. Whether a subject has votes is decided from these
   * alone, so subjects without votes cost one request.
   *
   * @param ref Subject (of this instance's Congress)
   * @param options `refresh`: Congress.gov reports it changed; `maxAgeMs`: re-fetch an older copy
   * @returns Actions and provenance
   */
  async getSubjectActions(ref: SubjectRef, options: { refresh?: boolean; maxAgeMs?: number } = {}): Promise<{ actions: BillAction[]; sources: SourceRef[] }> {
    const overrides = options.refresh ? { forceRefresh: true } : options.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;
    const { result, sources } = await this.collectSources(() => this.fetchActions(this.subjectEndpoint(ref), overrides));
    return { actions: result, sources };
  }

  /**
   * Everything about a subject: detail, actions and, for bills, titles, CRS
   * summaries and related bills.
   *
   * @param ref Subject (of this instance's Congress)
   * @param options Cache policy, as for {@link getSubjectActions}
   * @param actions Actions already fetched (with their sources), to avoid fetching them twice
   * @returns Raw subject with the provenance of every response, detail first
   */
  async getSubject(
    ref: SubjectRef,
    options: { refresh?: boolean; maxAgeMs?: number } = {},
    actions?: { actions: BillAction[]; sources: SourceRef[] },
  ): Promise<RawSubject> {
    const overrides = options.refresh ? { forceRefresh: true } : options.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;
    const [, , type, num, part] = ref.id.match(/^(\d+)-([a-z]+)-(\d+)(?:-([a-z0-9]+))?$/) ?? [];
    const acts = actions ?? (await this.getSubjectActions(ref, options));
    const base = { congress: this.congressionalTerm, actions: acts.actions };
    switch (ref.type) {
      case "bill": {
        const { result, sources } = await this.collectSources(async () => {
          const info = await this.fetchBillInfo(type, num, overrides);
          if (!info?.bill) throw new Error(`No bill detail for ${ref.id}`);
          const titles = await this.fetchBillTitles(type, num, { limit: 250 }, overrides);
          return {
            detail: info.bill,
            titles: titles?.titles ?? ([] as RawBillTitle[]),
            summaries: await this.fetchBillSummaries(type, num, overrides),
            related: await this.fetchBillRelatedBills(type, num, overrides),
          };
        });
        return { ...base, ref: { type: "bill", id: ref.id }, ...result, sources: [sources[0], ...acts.sources, ...sources.slice(1)] };
      }
      case "amendment": {
        const { result, sources } = await this.collectSources(() => this.fetchAmendment(type as AmendmentTypes, num, overrides));
        if (!result?.amendment) throw new Error(`No amendment detail for ${ref.id}`);
        return { ...base, ref: { type: "amendment", id: ref.id }, detail: result.amendment, sources: [...sources, ...acts.sources] };
      }
      case "nomination": {
        const { result, sources } = await this.collectSources(() => this.fetchNomination(num, part, overrides));
        if (!result?.nomination) throw new Error(`No nomination detail for ${ref.id}`);
        return { ...base, ref: { type: "nomination", id: ref.id }, detail: result.nomination, sources: [...sources, ...acts.sources] };
      }
      case "treaty": {
        const { result, sources } = await this.collectSources(() => this.fetchTreaty(num, part, overrides));
        if (!result) throw new Error(`No treaty detail for ${ref.id}`);
        return { ...base, ref: { type: "treaty", id: ref.id }, detail: result, sources: [...sources, ...acts.sources] };
      }
    }
  }

  /**
   * Bills, nominations or treaties of this Congress that Congress.gov reports
   * changed since a time (all of them when `since` is omitted).
   *
   * @param kind Subject type
   * @param since ISO time of the last run
   * @returns Subject references
   */
  async listChangedSubjects(kind: "bill" | "nomination" | "treaty", since?: string): Promise<SubjectRef[]> {
    const from = since ? since.replace(/\.\d+Z$/, "Z") : undefined;
    const c = this.congressionalTerm;
    if (kind === "bill") {
      return (await this.fetchAllBills(c, from)).filter((r) => r.type && r.number).map((r) => ({ type: "bill", id: billId(c, r.type, r.number) }));
    }
    if (kind === "nomination") {
      return (await this.fetchAllNominations(c, from)).filter((r) => r.number).map((r) => ({ type: "nomination", id: nominationId(c, r.number, r.partNumber) }));
    }
    return (await this.fetchAllTreaties(c, from)).filter((r) => r.number).map((r) => ({ type: "treaty", id: treatyId(r.congressReceived ?? c, r.number, r.suffix) }));
  }
}
