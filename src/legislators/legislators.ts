/**
 * `Legislators`: the congress-legislators YAML and senate.gov member data,
 * loaded on `initialize()`, and the files built from them: rosters, legislator
 * files, and the Senate LIS → bioguide mapping the Senate vote builder needs.
 */
import * as fs from "fs";
import * as path from "path";
import { downloadFile } from "../utils/fetchUtils.js";
import { AbstractCongressApi } from "../api-congress-gov/abstract-api.js";
import type { Chamber, SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { LegislatorFile, LegislatorMemberFields, RosterFile } from "./legislators.types.js";
import type {
  RawLegislator,
  RawLegislatorsData,
  RawLegislatorsSocialMediaData,
  RawLegislatorSocialMedia,
  RawSenateMemberData,
  RawSenateMember,
} from "./legislators-raw-files.types.js";
import { buildRoster } from "./roster.js";
import { buildLegislatorFile } from "./legislator-file.js";
import { YamlUtils, YamlDownloadConfig } from "../utils/yaml-utils.js";
import { XmlUtils, XmlDownloadConfig } from "../utils/xml-utils.js";
import { CacheConfig } from "../utils/cache-config.js";

const GITHUB_RAW_BASE =
  "https://raw.githubusercontent.com/unitedstates/congress-legislators/main";
export const LEGISLATORS_CURRENT_URL = `${GITHUB_RAW_BASE}/legislators-current.yaml`;
export const LEGISLATORS_HISTORICAL_URL = `${GITHUB_RAW_BASE}/legislators-historical.yaml`;
export const LEGISLATORS_SOCIAL_URL = `${GITHUB_RAW_BASE}/legislators-social-media.yaml`;
export const SENATE_MEMBERS_URL =
  "https://www.senate.gov/legislative/LIS_MEMBER/cvc_member_data.xml";

/**
 * How long the downloaded legislator source files (YAML + Senate XML) are reused
 * before being fetched again. They change whenever a member is seated or leaves,
 * and the site's CI restores `.cache/` between daily runs, so a permanent cache
 * would freeze them (newly seated senators would never be mapped from LIS ids).
 */
export const LEGISLATOR_SOURCES_MAX_AGE_MS = 12 * 60 * 60 * 1000;


/**
 * Legislators class for downloading, processing, and managing legislator data
 * Extends AbstractCongressApi to leverage Congress.gov API capabilities
 */
export class Legislators extends AbstractCongressApi {
  private legislatorsMap: Map<string, RawLegislator> = new Map();
  private socialMediaMap: Map<string, RawLegislatorSocialMedia> = new Map();
  private senateMembersMap: Map<string, RawSenateMember> = new Map();
  private lisMemberIdToBioguideMap: Map<string, string> = new Map();
  /** Current + historical YAML records, as loaded */
  private legislatorsData: RawLegislatorsData = [];
  /** Provenance of the YAML and senate.gov files the data came from */
  private legislatorSources: SourceRef[] = [];
  private yamlUtils: typeof YamlUtils;
  protected xmlUtils: typeof XmlUtils;

  constructor(
    congressionalTerm: number = 119,
    fetchFunction: typeof fetch = fetch,
    cacheDir?: string,
    yamlUtils: typeof YamlUtils = YamlUtils,
    fsModule: typeof fs = fs,
    xmlUtils: typeof XmlUtils = XmlUtils,
    skipCache: boolean = false,
  ) {
    // Initialize parent class with default cache dir for congress API
    // This will use .cache/congress for API calls like /member/*
    super(congressionalTerm, fetchFunction, cacheDir, skipCache);
    
    this.yamlUtils = yamlUtils;
    this.xmlUtils = xmlUtils;
    // fsModule parameter kept for backward compatibility with existing code
  }

  /**
   * Implementation of abstract initializeSpecific method
   * Downloads and processes legislator data from YAML/XML sources
   * @param skipCache - Whether to skip cache and force fresh downloads
   */
  protected async initializeSpecific(skipCache: boolean = false): Promise<void> {
    console.log("Starting legislator data download and processing...");

    // Fetch legislator data from all sources
    const { legislatorsData, socialMediaData, senateMembersData} = 
      await this.fetchLegislatorDataSources(skipCache);

    console.log(`Downloaded ${legislatorsData.length} legislators (current + historical)`);
    console.log(`Downloaded ${socialMediaData.length} social media records`);
    
    const senateMembers = XmlUtils.toArray(senateMembersData?.senators?.senator);
    console.log(`Downloaded ${senateMembers.length} Senate members from XML`);

    // Build maps for efficient lookup
    this.legislatorsData = legislatorsData;
    this.buildLegislatorMaps(legislatorsData, socialMediaData, senateMembers);

    console.log("Legislator data initialization complete.");
  }

  /**
   * Fetches legislator data from YAML and XML sources
   * @param skipCache - Whether to skip cache and force fresh downloads
   */
  private async fetchLegislatorDataSources(skipCache: boolean = false): Promise<{
    legislatorsData: RawLegislatorsData;
    socialMediaData: RawLegislatorsSocialMediaData;
    senateMembersData: RawSenateMemberData;
  }> {
    // Configure YAML downloads with caching (permanent cache) — current + historical so all members who appear in vote data are included
    const yamlDownloadConfigs: YamlDownloadConfig[] = [
      {
        url: LEGISLATORS_CURRENT_URL,
        cacheDir: CacheConfig.getLegislatorsCacheDir(),
        cacheFilename: "legislators-current.yaml",
        useCache: true,
        skipCache,
        maxAgeMs: LEGISLATOR_SOURCES_MAX_AGE_MS,
      },
      {
        url: LEGISLATORS_SOCIAL_URL,
        cacheDir: CacheConfig.getLegislatorsCacheDir(),
        cacheFilename: "legislators-social-media.yaml",
        useCache: true,
        skipCache,
        maxAgeMs: LEGISLATOR_SOURCES_MAX_AGE_MS,
      },
      {
        url: LEGISLATORS_HISTORICAL_URL,
        cacheDir: CacheConfig.getLegislatorsCacheDir(),
        cacheFilename: "legislators-historical.yaml",
        useCache: true,
        skipCache,
        maxAgeMs: LEGISLATOR_SOURCES_MAX_AGE_MS,
      },
    ];

    // Configure XML download for Senate members (permanent cache)
    const xmlDownloadConfig: XmlDownloadConfig = {
      url: SENATE_MEMBERS_URL,
      cacheDir: CacheConfig.getLegislatorsCacheDir(),
      cacheFilename: "cvc_member_data.xml",
      useCache: true,
      skipCache,
      maxAgeMs: LEGISLATOR_SOURCES_MAX_AGE_MS,
      parseXml: true,
    };

    // Download YAML and XML files in parallel
    const [
      yamlResults,
      senateMembersResult,
    ] = await Promise.all([
      this.yamlUtils.downloadMultipleYaml<
        RawLegislatorsData | RawLegislatorsSocialMediaData
      >(yamlDownloadConfigs),
      this.xmlUtils.downloadXml<RawSenateMemberData>(xmlDownloadConfig),
    ]);

    const [legislatorsCurrentResult, socialMediaResult, legislatorsHistoricalResult] = yamlResults;
    if (legislatorsCurrentResult.fromCache) {
      console.log("Legislators current data loaded from cache");
    }
    if (socialMediaResult.fromCache) {
      console.log("Social media data loaded from cache");
    }
    if (legislatorsHistoricalResult.fromCache) {
      console.log("Legislators historical data loaded from cache");
    }
    if (senateMembersResult.fromCache) {
      console.log("Senate members data loaded from cache");
    }

    this.legislatorSources = [legislatorsHistoricalResult.source, legislatorsCurrentResult.source, socialMediaResult.source, senateMembersResult.source].filter(
      (x): x is SourceRef => !!x,
    );

    const current = legislatorsCurrentResult.data as RawLegislatorsData;
    const historical = legislatorsHistoricalResult.data as RawLegislatorsData;
    // Current last so current overwrites historical for the same bioguide in buildLegislatorMaps
    const legislatorsData: RawLegislatorsData = [...historical, ...current];

    return {
      legislatorsData,
      socialMediaData: socialMediaResult.data as RawLegislatorsSocialMediaData,
      senateMembersData: senateMembersResult.data,
    };
  }

  /**
   * Builds internal maps for efficient lookup of legislator data
   */
  private buildLegislatorMaps(
    legislatorsData: RawLegislatorsData,
    socialMediaData: RawLegislatorsSocialMediaData,
    senateMembers: RawSenateMember[],
  ): void {
    // Build legislator map
    legislatorsData.forEach((legislator) => {
      if (legislator.id?.bioguide) {
        this.legislatorsMap.set(legislator.id.bioguide, legislator);
      }
    });

    // Build social media map - store full object with id and social properties
    socialMediaData.forEach((socialMedia) => {
      if (socialMedia.id?.bioguide) {
        this.socialMediaMap.set(socialMedia.id.bioguide, socialMedia);
      }
    });

    // Build senate members map
    senateMembers.forEach((senator) => {
      if (senator.bioguideId) {
        this.senateMembersMap.set(senator.bioguideId, senator);
      }
    });

    // Build LIS member ID to bioguide ID map for senate votes
    // First, populate from main legislators data (includes historical members)
    legislatorsData.forEach((legislator) => {
      if (legislator.id?.lis && legislator.id?.bioguide) {
        this.lisMemberIdToBioguideMap.set(legislator.id.lis, legislator.id.bioguide);
      }
    });
    
    // Then, override with Senate XML data (more current/accurate for current senators)
    senateMembers.forEach((senator) => {
      const lisMemberId = senator["@_lis_member_id"];
      if (lisMemberId && senator.bioguideId) {
        this.lisMemberIdToBioguideMap.set(lisMemberId, senator.bioguideId);
      }
    });
  }





  /**
   * Get bioguide ID from LIS member ID
   * Used for mapping senate vote member IDs to bioguide IDs
   * @param lis_member_id - The LIS member ID from senate vote XML
   * @returns The bioguide ID or undefined if not found
   */
  bioguideIdFromLisMemberId(lis_member_id: string): string | undefined {
    return this.lisMemberIdToBioguideMap.get(lis_member_id);
  }

  /**
   * Senate LIS member id of a member, from the YAML or senate.gov.
   *
   * @param bioguideId Member
   * @returns LIS id, when the member served in the Senate
   */
  lisMemberIdFromBioguideId(bioguideId: string): string | undefined {
    return this.legislatorsMap.get(bioguideId)?.id?.lis ?? this.senateMembersMap.get(bioguideId)?.["@_lis_member_id"];
  }

  /**
   * Provenance of the legislator source files (YAML, senate.gov member data).
   *
   * @returns Sources
   */
  getLegislatorSources(): SourceRef[] {
    return [...this.legislatorSources];
  }

  /**
   * Who held each seat of a chamber during a Congress.
   *
   * @param chamber Chamber
   * @param congress Congress number (default: this instance's)
   * @returns The roster
   */
  async getRoster(chamber: Chamber, congress: number = this.congressionalTerm): Promise<RosterFile> {
    await this.ensureInitialized();
    const sources = this.getLegislatorSources().filter((s) => !s.url.includes("social-media"));
    return buildRoster(congress, chamber, this.legislatorsData, (id) => this.lisMemberIdFromBioguideId(id), sources);
  }

  /**
   * One member's legislator file: names and terms from the YAML, portrait,
   * website and status from Congress.gov `/member` (cached for a week). The
   * portrait is downloaded once.
   *
   * @param bioguideId Member
   * @param options `today` (YYYY-MM-DD) and the legislators directory to put `portraits/` in
   * @returns The file, or undefined for a member the YAML does not know
   */
  async getLegislatorFile(bioguideId: string, options: { today: string; legislatorsDir?: string }): Promise<LegislatorFile | undefined> {
    await this.ensureInitialized();
    const leg = this.legislatorsMap.get(bioguideId);
    if (!leg) return undefined;
    let member: LegislatorMemberFields | undefined;
    let memberSources: SourceRef[] = [];
    try {
      const { result, sources } = await this.collectSources(() => this.fetchMemberInfo(bioguideId, undefined, { maxAgeMs: 7 * 24 * 3600 * 1000 }));
      member = result.member;
      memberSources = sources;
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
    let portraitFile: string | null = null;
    const imageUrl = member?.depiction?.imageUrl;
    if (imageUrl && options.legislatorsDir) {
      const rel = `portraits/${bioguideId}.jpg`;
      if (await downloadFile(imageUrl, path.join(options.legislatorsDir, rel), this.fetchFunction)) portraitFile = rel;
    }
    return buildLegislatorFile(leg, member, {
      today: options.today,
      lis: this.lisMemberIdFromBioguideId(bioguideId),
      social: this.socialMediaMap.get(bioguideId)?.social,
      portraitFile,
      sources: [
        ...this.getLegislatorSources().filter((s) => !s.url.includes("cvc_member_data") && (this.socialMediaMap.has(bioguideId) || !s.url.includes("social-media"))),
        ...memberSources,
      ],
    });
  }
}
