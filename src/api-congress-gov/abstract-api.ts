import * as fs from "fs";
import * as path from "path";
import { AsyncLocalStorage } from "node:async_hooks";
import { makeCachedApiCall, getCacheFilePath, CachedApiCallConfig } from "../utils/fetchUtils.js";
import {
  HouseRollCallVote,
  HouseRollCallVoteDetails,
  HouseVoteMember,
  HouseVoteListResponse,
  HouseVoteResponse,
  HouseMembersResponse,
  BillResponse,
  BillActionsResponse,
  BillTitlesResponse,
  BillListResponse,
  BaseBillSummary,
  MemberResponse,
  MemberListResponse,
  SponsoredLegislationResponse,
  CosponsoredLegislationResponse,
  CommitteeListResponse,
  NominationListResponse,
  NominationInfo,
  NominationResponse,
  AmendmentResponse,
  ActionsResponse,
  BillAction,
  BillSummariesResponse,
  BillSummary,
  BillRelatedBillsResponse,
  BillRelatedBill,
  CongressApiPagination,
  CongressResponse,
  CongressInfo,
  TreatyInfo,
  TreatyListResponse,
  TreatyResponse,
  TreatyDetail,
  AmendmentTypes,
  SourceRef,
} from "./abstract-api.types.js";

const API_BASE_URL = "https://api.congress.gov/v3";

/** Congress.gov allows 5,000 requests an hour per key: one request every 750 ms stays under it. */
export const CONGRESS_API_MIN_INTERVAL_MS = 750;

/** Largest page Congress.gov serves. */
export const CONGRESS_API_PAGE_LIMIT = 250;

/** Time of the last network request to Congress.gov, shared by every instance (they share one key). */
let lastCongressRequestAt = 0;

/** Sources recorded by the calls inside {@link AbstractCongressApi.collectSources}. */
const sourceCollector = new AsyncLocalStorage<SourceRef[]>();

/**
 * Get the Congress.gov API key from environment variable
 * Users must set CONGRESS_API_KEY environment variable
 * Get your free API key at: https://api.congress.gov/sign-up/
 */
function getApiKey(): string {
  const apiKey = process.env.CONGRESS_API_KEY;
  if (!apiKey) {
    throw new Error(
      'CONGRESS_API_KEY environment variable is required. ' +
      'Get your free API key at: https://api.congress.gov/sign-up/'
    );
  }
  return apiKey;
}

/**
 * Creates a Congress.gov API configuration
 * @param apiKey - Congress.gov API key
 * @param cacheDir - Cache directory path
 * @param options - Additional options
 * @returns CachedApiCallConfig for Congress.gov
 */
function createCongressApiConfig(
  apiKey: string,
  cacheDir: string,
  options: {
    skipCache?: boolean;
  } = {},
): CachedApiCallConfig {
  return {
    baseUrl: API_BASE_URL,
    apiKey,
    cacheDir,
    format: "json",
    skipCache: options.skipCache !== undefined ? options.skipCache : false,
    retry: { attempts: 4 },
  };
}

/**
 * Abstract base class for Congress API operations
 * Provides common functionality for fetching raw data from api.congress.gov
 * Returns unmodified API responses - no data conversion or transformation
 * Focused purely on API interactions without legislator data management
 */
export abstract class AbstractCongressApi {
  protected congressionalTerm: number;
  protected isInitialized: boolean = false;
  protected fetchFunction: typeof fetch;
  protected apiConfig: CachedApiCallConfig;
  protected apiCallCount: number = 0;

  constructor(
    congressionalTerm: number = 119,
    fetchFunction: typeof fetch = fetch,
    cacheDir?: string,
    skipCache: boolean = false,
  ) {
    this.congressionalTerm = congressionalTerm;
    this.fetchFunction = fetchFunction;
    
    // Create Congress API configuration with caching
    const defaultCacheDir = cacheDir || path.join(process.cwd(), '.cache', 'congress');
    this.apiConfig = createCongressApiConfig(getApiKey(), defaultCacheDir, { skipCache });
    // Space real requests to stay under the hourly limit; an injected fetch (tests) is not throttled
    if (fetchFunction === globalThis.fetch) {
      this.apiConfig.beforeRequest = async () => {
        const wait = lastCongressRequestAt + CONGRESS_API_MIN_INTERVAL_MS - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        lastCongressRequestAt = Date.now();
      };
    }
  }

  /**
   * Initialize the class
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    // Call the specific implementation's initialization
    await this.initializeSpecific();

    this.isInitialized = true;
  }

  /**
   * Abstract method for chamber-specific initialization
   */
  protected abstract initializeSpecific(): Promise<void>;


  /**
   * Ensures the class is initialized before performing operations
   */
  protected async ensureInitialized(): Promise<void> {
    if (!this.isInitialized) {
      await this.initialize();
    }
  }

  /**
   * Get the congressional term
   */
  getCongressionalTerm(): number {
    return this.congressionalTerm;
  }

  /**
   * Makes a cached API call to Congress.gov with authentication and standard parameters
   * @param endpoint - The API endpoint (without base URL)
   * @param params - Optional query parameters for the API call
   * @param configOverrides - Optional per-call overrides for cache behaviour (e.g. `{ forceRefresh: true }`)
   * @returns Promise resolving to the parsed JSON response
   */
  protected async makeCongressApiCall<T>(
    endpoint: string,
    params?: Record<string, any>,
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<T> {
    this.apiCallCount++;
    const collected = sourceCollector.getStore();
    const config: CachedApiCallConfig = {
      ...this.apiConfig,
      ...configOverrides,
      ...(collected ? { onSource: (source: SourceRef) => collected.push(source) } : {}),
    };
    return makeCachedApiCall<T>(endpoint, config, params, this.fetchFunction);
  }

  /**
   * Runs `fn` and returns the provenance of every Congress.gov response it
   * used, cached or fetched, in call order. Calls made concurrently outside
   * `fn` are not mixed in (the collector follows the async context).
   *
   * @param fn Work that calls the fetch methods
   * @returns Its result and the sources of its calls
   */
  protected async collectSources<T>(fn: () => Promise<T>): Promise<{ result: T; sources: SourceRef[] }> {
    const sources: SourceRef[] = [];
    const result = await sourceCollector.run(sources, fn);
    return { result, sources };
  }

  /**
   * Fetches every page of a Congress.gov list endpoint.
   *
   * @param endpoint List endpoint
   * @param key Response property holding the items (e.g. `bills`)
   * @param params Extra query parameters (e.g. `fromDateTime`)
   * @param configOverrides Per-call cache overrides (lists that change: `{ forceRefresh: true }`)
   * @returns All items, in API order
   */
  protected async fetchAllPages<T>(
    endpoint: string,
    key: string,
    params: Record<string, string | number | undefined> = {},
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<T[]> {
    const items: T[] = [];
    for (let offset = 0; ; offset += CONGRESS_API_PAGE_LIMIT) {
      const page = await this.makeCongressApiCall<Record<string, unknown> & { pagination?: CongressApiPagination }>(
        endpoint,
        { ...params, offset, limit: CONGRESS_API_PAGE_LIMIT },
        configOverrides,
      );
      const pageItems = (page[key] as T[] | undefined) ?? [];
      items.push(...pageItems);
      if (!page.pagination?.next || pageItems.length === 0) return items;
    }
  }

  /**
   * Get the number of API calls made
   */
  getApiCallCount(): number {
    return this.apiCallCount;
  }

  /**
   * Reset the API call counter
   */
  resetApiCallCount(): void {
    this.apiCallCount = 0;
  }

  /**
   * Get the API key (for debugging purposes)
   */
  protected getApiKey(): string {
    return this.apiConfig.apiKey;
  }

  /**
   * Get the API base URL
   */
  protected getApiBaseUrl(): string {
    return this.apiConfig.baseUrl;
  }

  /**
   * Get the cache directory
   */
  protected getCacheDir(): string {
    return this.apiConfig.cacheDir;
  }

  // ===== HOUSE VOTES API METHODS =====

  /**
   * Fetches every House roll call of a session (all pages). The list changes
   * daily, so pass `{ forceRefresh: true }` for a current copy.
   *
   * @param congress Congress number
   * @param session Session number
   * @param configOverrides Per-call cache overrides
   * @returns Roll calls; empty before the session's first vote (Congress.gov answers 404)
   */
  protected async fetchHouseVotes(
    congress: number,
    session: number = 1,
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<HouseRollCallVote[]> {
    try {
      return await this.fetchAllPages<HouseRollCallVote>(`/house-vote/${congress}/${session}`, "houseRollCallVotes", {}, configOverrides);
    } catch (error) {
      if ((error as { status?: number }).status === 404) return [];
      throw error;
    }
  }

  /**
   * Fetches detailed House vote data for a specific vote
   */
  protected async fetchHouseVoteDetails(
    congress: number,
    session: number,
    rollCallNumber: number,
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<HouseRollCallVoteDetails> {
    const endpoint = `/house-vote/${congress}/${session}/${rollCallNumber}`;
    const response = await this.makeCongressApiCall<HouseVoteResponse>(endpoint, undefined, configOverrides);
    return response.houseRollCallVote;
  }

  /**
   * Fetches House vote member data for a specific vote
   */
  protected async fetchHouseVoteMembers(
    congress: number,
    session: number,
    rollCallNumber: number,
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<HouseVoteMember[]> {
    // The members endpoint returns every member in one response (no pagination)
    const endpoint = `/house-vote/${congress}/${session}/${rollCallNumber}/members`;
    const response = await this.makeCongressApiCall<HouseMembersResponse>(endpoint, { limit: 500 }, configOverrides);

    if (
      !response.houseRollCallVoteMemberVotes?.results ||
      !Array.isArray(response.houseRollCallVoteMemberVotes.results)
    ) {
      throw new Error("No member votes found in the members data");
    }

    return response.houseRollCallVoteMemberVotes.results;
  }

  // ===== BILLS API METHODS =====

  /**
   * Fetches all bills for a given congress
   */
  protected async fetchBills(
    congress: number,
    params?: { offset?: number; limit?: number; fromDateTime?: string; toDateTime?: string },
  ): Promise<BaseBillSummary[]> {
    const endpoint = `/bill/${congress}`;
    const response = await this.makeCongressApiCall<BillListResponse>(endpoint, params);

    if (!response.bills || !Array.isArray(response.bills)) {
      throw new Error("Invalid API response: bills array is missing");
    }

    return response.bills;
  }

  /**
   * Fetches bills for a given congress and bill type
   */
  protected async fetchBillsByType(
    congress: number,
    billType: string,
    params?: { offset?: number; limit?: number; fromDateTime?: string; toDateTime?: string },
  ): Promise<BaseBillSummary[]> {
    const endpoint = `/bill/${congress}/${billType.toLowerCase()}`;
    const response = await this.makeCongressApiCall<BillListResponse>(endpoint, params);

    if (!response.bills || !Array.isArray(response.bills)) {
      throw new Error("Invalid API response: bills array is missing");
    }

    return response.bills;
  }

  /**
   * Fetches bill information from Congress.gov API with caching
   * Returns the raw API response
   */
  protected async fetchBillInfo(
    billType: string,
    billNumber: string,
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<BillResponse | undefined> {
    try {
      if (!billType || !billNumber) {
        return undefined;
      }

      const endpoint = `/bill/${this.congressionalTerm}/${billType.toLowerCase()}/${billNumber}`;

      // Fetch from API (caching is handled by fetchUtils)
      const response = await this.makeCongressApiCall<BillResponse>(endpoint, undefined, configOverrides);

      return response;
    } catch (error) {
      console.warn(
        `Error fetching bill information for ${billType} ${billNumber}:`,
        error,
      );
      return undefined;
    }
  }

  /**
   * Fetches bill actions from Congress.gov API with caching
   * Returns the raw API response containing all actions for the bill
   * Automatically paginates to fetch all actions if there are more than 250
   */
  protected async fetchBillActions(
    billType: string,
    billNumber: string,
    params?: { offset?: number; limit?: number },
  ): Promise<BillActionsResponse | undefined> {
    try {
      if (!billType || !billNumber) {
        return undefined;
      }

      const endpoint = `/bill/${this.congressionalTerm}/${billType.toLowerCase()}/${billNumber}/actions`;
      const pageLimit = params?.limit || 250; // Use 250 as default to get most actions in one call
      
      // Fetch first page
      const firstResponse = await this.makeCongressApiCall<BillActionsResponse>(endpoint, {
        ...params,
        offset: params?.offset || 0,
        limit: pageLimit,
      });

      if (!firstResponse?.actions) {
        return firstResponse;
      }

      // Check if we need to paginate (more actions than we got)
      const totalCount = firstResponse.pagination?.count || firstResponse.actions.length;
      let allActions = [...firstResponse.actions];

      // If there are more actions, fetch remaining pages
      if (totalCount > allActions.length && !params?.limit) {
        let currentOffset = pageLimit;
        while (allActions.length < totalCount) {
          const nextResponse = await this.makeCongressApiCall<BillActionsResponse>(endpoint, {
            offset: currentOffset,
            limit: pageLimit,
          });

          if (!nextResponse?.actions || nextResponse.actions.length === 0) {
            break;
          }

          allActions = allActions.concat(nextResponse.actions);
          currentOffset += pageLimit;
        }
      }

      const result = {
        ...firstResponse,
        actions: allActions,
      };

      // Write full response to canonical cache path (actions.json) so build-from-cache can use it
      if (!this.apiConfig.skipCache) {
        try {
          const canonicalPath = getCacheFilePath(this.apiConfig.cacheDir, endpoint);
          const dir = path.dirname(canonicalPath);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(canonicalPath, JSON.stringify(result, null, 2));
        } catch {
          // ignore
        }
      }

      return result;
    } catch (error) {
      console.warn(
        `Error fetching bill actions for ${billType} ${billNumber}:`,
        error,
      );
      return undefined;
    }
  }

  /**
   * Fetches bill titles from Congress.gov API with caching
   * Returns the raw API response containing all titles for the bill
   */
  protected async fetchBillTitles(
    billType: string,
    billNumber: string,
    params?: { offset?: number; limit?: number },
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<BillTitlesResponse | undefined> {
    try {
      if (!billType || !billNumber) {
        return undefined;
      }

      const endpoint = `/bill/${this.congressionalTerm}/${billType.toLowerCase()}/${billNumber}/titles`;

      // Fetch from API (caching is handled by fetchUtils)
      const response = await this.makeCongressApiCall<BillTitlesResponse>(endpoint, params, configOverrides);

      return response;
    } catch (error) {
      console.warn(
        `Error fetching bill titles for ${billType} ${billNumber}:`,
        error,
      );
      return undefined;
    }
  }

  // ===== MEMBERS API METHODS =====

  /**
   * Fetches member information by bioguide ID
   */
  protected async fetchMemberInfo(bioguideId: string, params?: Record<string, any>, configOverrides?: Partial<CachedApiCallConfig>): Promise<MemberResponse> {
    const endpoint = `/member/${bioguideId}`;
    return this.makeCongressApiCall<MemberResponse>(endpoint, params, configOverrides);
  }

  /**
   * Fetches list of all members
   */
  protected async fetchMembers(params?: { currentMember?: boolean; offset?: number; limit?: number; fromDateTime?: string; toDateTime?: string }): Promise<MemberListResponse> {
    const endpoint = `/member`;
    return this.makeCongressApiCall<MemberListResponse>(endpoint, params);
  }

  /**
   * Fetches members of a specific congress term.
   * Uses /member/congress/{congress} which scopes the list to that term only,
   * eliminating the need for date-range filtering on the YAML data.
   *
   * @param congress - Congressional term number
   * @param params - Pagination parameters
   * @param configOverrides - Per-call cache config overrides (e.g. `{ forceRefresh: true }`)
   */
  protected async fetchMembersByCongress(
    congress: number,
    params?: { offset?: number; limit?: number },
    configOverrides?: Partial<CachedApiCallConfig>,
  ): Promise<MemberListResponse> {
    const endpoint = `/member/congress/${congress}`;
    return this.makeCongressApiCall<MemberListResponse>(endpoint, params, configOverrides);
  }

  /**
   * Fetches sponsored legislation for a member by bioguide ID
   */
  protected async fetchMemberSponsoredLegislation(
    bioguideId: string,
    params?: { offset?: number; limit?: number },
  ): Promise<SponsoredLegislationResponse> {
    const endpoint = `/member/${bioguideId}/sponsored-legislation`;
    return this.makeCongressApiCall<SponsoredLegislationResponse>(endpoint, params);
  }

  /**
   * Fetches cosponsored legislation for a member by bioguide ID
   */
  protected async fetchMemberCosponsoredLegislation(
    bioguideId: string,
    params?: { offset?: number; limit?: number },
  ): Promise<CosponsoredLegislationResponse> {
    const endpoint = `/member/${bioguideId}/cosponsored-legislation`;
    return this.makeCongressApiCall<CosponsoredLegislationResponse>(endpoint, params);
  }

  // ===== COMMITTEES API METHODS =====

  /**
   * Fetches committee information
   */
  protected async fetchCommittees(
    congress: number,
    chamber?: 'house' | 'senate',
    params?: { offset?: number; limit?: number },
  ): Promise<CommitteeListResponse> {
    const endpoint = chamber 
      ? `/committee/${congress}/${chamber}`
      : `/committee/${congress}`;
    return this.makeCongressApiCall<CommitteeListResponse>(endpoint, params);
  }

  // ===== BILL DETAIL LISTS =====

  /**
   * Fetches a bill's CRS summaries (every version).
   *
   * @param billType Bill type
   * @param billNumber Bill number
   * @param configOverrides Per-call cache overrides
   * @returns Summaries
   */
  protected async fetchBillSummaries(billType: string, billNumber: string, configOverrides?: Partial<CachedApiCallConfig>): Promise<BillSummary[]> {
    return this.fetchAllPages<BillSummary>(`/bill/${this.congressionalTerm}/${billType.toLowerCase()}/${billNumber}/summaries`, "summaries" satisfies keyof BillSummariesResponse, {}, configOverrides);
  }

  /**
   * Fetches a bill's related bills.
   *
   * @param billType Bill type
   * @param billNumber Bill number
   * @param configOverrides Per-call cache overrides
   * @returns Related bills
   */
  protected async fetchBillRelatedBills(billType: string, billNumber: string, configOverrides?: Partial<CachedApiCallConfig>): Promise<BillRelatedBill[]> {
    return this.fetchAllPages<BillRelatedBill>(`/bill/${this.congressionalTerm}/${billType.toLowerCase()}/${billNumber}/relatedbills`, "relatedBills" satisfies keyof BillRelatedBillsResponse, {}, configOverrides);
  }

  // ===== ACTIONS (any subject) =====

  /**
   * Fetches every action of a subject. Bills, amendments, nominations and
   * treaties share the action shape ({@link BillAction}).
   *
   * @param subjectEndpoint e.g. `/amendment/119/samdt/2307`, `/nomination/119/1272-16`, `/treaty/119/5`
   * @param configOverrides Per-call cache overrides
   * @returns Actions, newest first (Congress.gov order)
   */
  protected async fetchActions(subjectEndpoint: string, configOverrides?: Partial<CachedApiCallConfig>): Promise<BillAction[]> {
    return this.fetchAllPages<BillAction>(`${subjectEndpoint}/actions`, "actions" satisfies keyof ActionsResponse, {}, configOverrides);
  }

  // ===== AMENDMENTS API METHODS =====

  /**
   * Fetches an amendment.
   *
   * @param amendmentType e.g. `samdt`
   * @param amendmentNumber Number
   * @param configOverrides Per-call cache overrides
   * @returns Raw response
   */
  protected async fetchAmendment(amendmentType: AmendmentTypes, amendmentNumber: string | number, configOverrides?: Partial<CachedApiCallConfig>): Promise<AmendmentResponse> {
    return this.makeCongressApiCall<AmendmentResponse>(`/amendment/${this.congressionalTerm}/${amendmentType.toLowerCase()}/${amendmentNumber}`, undefined, configOverrides);
  }

  // ===== NOMINATIONS API METHODS =====

  /**
   * Fetches one page of the nomination list.
   */
  protected async fetchNominations(congress: number, params?: { offset?: number; limit?: number }): Promise<NominationListResponse> {
    const endpoint = `/nomination/${congress}`;
    return this.makeCongressApiCall<NominationListResponse>(endpoint, params);
  }

  /**
   * Fetches every nomination of a Congress, or those changed since a time.
   *
   * @param congress Congress number
   * @param fromDateTime ISO time (`YYYY-MM-DDTHH:MM:SSZ`); omit for all
   * @returns List rows
   */
  protected async fetchAllNominations(congress: number, fromDateTime?: string): Promise<NominationInfo[]> {
    return this.fetchAllPages<NominationInfo>(`/nomination/${congress}`, "nominations", { fromDateTime }, { forceRefresh: true });
  }

  /**
   * Fetches a nomination (or one part of a split nomination).
   *
   * @param nominationNumber Number
   * @param partNumber Part, for split nominations ("16" in PN1272-16)
   * @param configOverrides Per-call cache overrides
   * @returns Raw response
   */
  protected async fetchNomination(nominationNumber: string | number, partNumber?: string, configOverrides?: Partial<CachedApiCallConfig>): Promise<NominationResponse> {
    return this.makeCongressApiCall<NominationResponse>(`/nomination/${this.congressionalTerm}/${nominationNumber}${partNumber ? `-${partNumber}` : ""}`, undefined, configOverrides);
  }

  // ===== TREATIES API METHODS =====

  /**
   * Fetches every treaty received in a Congress, or those changed since a time.
   *
   * @param congress Congress number
   * @param fromDateTime ISO time; omit for all
   * @returns List rows
   */
  protected async fetchAllTreaties(congress: number, fromDateTime?: string): Promise<TreatyInfo[]> {
    return this.fetchAllPages<TreatyInfo>(`/treaty/${congress}`, "treaties" satisfies keyof TreatyListResponse, { fromDateTime }, { forceRefresh: true });
  }

  /**
   * Fetches a treaty (or one part of it).
   *
   * @param treatyNumber Number
   * @param suffix Part letter, for treaties in parts
   * @param configOverrides Per-call cache overrides
   * @returns The treaty (Congress.gov answers with an array; its first entry)
   */
  protected async fetchTreaty(treatyNumber: string | number, suffix?: string, configOverrides?: Partial<CachedApiCallConfig>): Promise<TreatyDetail | undefined> {
    const response = await this.makeCongressApiCall<TreatyResponse>(`/treaty/${this.congressionalTerm}/${treatyNumber}${suffix ? `/${suffix.toUpperCase()}` : ""}`, undefined, configOverrides);
    return response.treaty?.[0];
  }

  /**
   * Fetches every bill of a Congress, or those changed since a time.
   *
   * @param congress Congress number
   * @param fromDateTime ISO time; omit for all
   * @returns List rows
   */
  protected async fetchAllBills(congress: number, fromDateTime?: string): Promise<BaseBillSummary[]> {
    return this.fetchAllPages<BaseBillSummary>(`/bill/${congress}`, "bills", { fromDateTime }, { forceRefresh: true });
  }

  // ===== CONGRESS API METHODS =====

  /**
   * Fetches the current Congress (refreshed every 12 hours).
   *
   * @returns Congress info
   */
  protected async fetchCurrentCongress(): Promise<CongressInfo> {
    const response = await this.makeCongressApiCall<CongressResponse>("/congress/current", undefined, { maxAgeMs: 12 * 3600 * 1000 });
    return response.congress;
  }
}
