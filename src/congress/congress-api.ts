/**
 * `CongressApi`: the vote-first records of one Congress. It fetches through the
 * methods it inherits from `AbstractCongressApi` (Congress.gov) and its
 * `xmlUtils` (senate.gov), and builds files with the pure builders in
 * `roll-calls.ts`, `actions.ts` and `subjects.ts`.
 */
import * as fs from "fs";
import * as path from "path";
import { Legislators } from "../legislators/legislators.js";
import { YamlUtils } from "../utils/yaml-utils.js";
import { XmlUnavailableError, XmlUtils } from "../utils/xml-utils.js";
import type { AmendmentTypes, BillAction, BillTitle, HouseRollCallVote, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { SenateRollCallVoteXml, SenateVoteMenuXml } from "./congress-raw-files.types.js";
import type { RollCallVoteFile, SubjectRef } from "./congress-api.types.js";
import { billId, nominationId, treatyId } from "./ids.js";
import { buildHouseRollCall, buildSenateRollCall, houseRecordParties, isSenateVoteXml, parseSenateMenu, senateMenuUrl, senateVoteUrl, type SenateBuild, type SenateMenuEntry } from "./roll-calls.js";
import type { RawSubject } from "./subjects.js";

export { getBillState } from "./bill-state.js";

/**
 * Congress.gov and senate.gov records of one Congress, as vote-first files.
 * Extends `Legislators`, so `initialize()` loads the legislator sources that
 * map Senate LIS ids and build rosters.
 */
export class CongressApi extends Legislators {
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
  }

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
            titles: titles?.titles ?? ([] as BillTitle[]),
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
   * @returns Subject references, each with Congress.gov's `updateDate` for it (the bill list gives a date, `YYYY-MM-DD`)
   */
  async listChangedSubjects(kind: "bill" | "nomination" | "treaty", since?: string): Promise<Array<SubjectRef & { updateDate?: string }>> {
    const from = since ? since.replace(/\.\d+Z$/, "Z") : undefined;
    const c = this.congressionalTerm;
    const withDate = <T extends SubjectRef>(ref: T, updateDate: string | undefined) => (updateDate ? { ...ref, updateDate } : ref);
    if (kind === "bill") {
      return (await this.fetchAllBills(c, from)).filter((r) => r.type && r.number).map((r) => withDate({ type: "bill" as const, id: billId(c, r.type, r.number) }, r.updateDate));
    }
    if (kind === "nomination") {
      return (await this.fetchAllNominations(c, from)).filter((r) => r.number).map((r) => withDate({ type: "nomination" as const, id: nominationId(c, r.number, r.partNumber) }, r.updateDate));
    }
    return (await this.fetchAllTreaties(c, from)).filter((r) => r.number).map((r) => withDate({ type: "treaty" as const, id: treatyId(r.congressReceived ?? c, r.number, r.suffix) }, r.updateDate));
  }
}
