/**
 * Loads the real-response fixtures under `src/fixtures/`.
 *
 * Every fixture there is a trimmed copy of a real Congress.gov, senate.gov or
 * congress-legislators response (see the note at the top of each file), never
 * a hand-written stand-in.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import { XmlUtils } from "../utils/xml-utils.js";
import type { RawLegislator, RawSenateMemberData } from "../legislators/legislators-raw-files.types.js";
import { Legislators, LEGISLATORS_CURRENT_URL, LEGISLATORS_HISTORICAL_URL, LEGISLATORS_SOCIAL_URL, SENATE_MEMBERS_URL } from "../legislators/legislators.js";
import { MockYamlUtils } from "../utils/mocks/mock-yaml-utils.js";
import { MockXmlUtils } from "../utils/mocks/mock-xml-utils.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

/**
 * Reads a fixture as text.
 *
 * @param relative Path under `src/fixtures/`
 * @returns File contents
 */
export function fixtureText(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

/**
 * Reads a JSON fixture.
 *
 * @param relative Path under `src/fixtures/`
 * @returns Parsed JSON
 */
export function fixtureJson<T>(relative: string): T {
  return JSON.parse(fixtureText(relative)) as T;
}

/**
 * The trimmed current + historical legislator YAML records.
 *
 * @returns Records
 */
export function fixtureLegislators(): RawLegislator[] {
  return ["current", "historical"].flatMap((n) => yaml.load(fixtureText(`legislators/legislators-${n}.yaml`)) as RawLegislator[]);
}

/**
 * The parsed `cvc_member_data.xml` fixture.
 *
 * @returns Parsed XML
 */
export function fixtureSenateMembers(): RawSenateMemberData {
  return XmlUtils.parse<RawSenateMemberData>(fixtureText("senate/cvc_member_data.xml"));
}

/**
 * Points the YAML/XML mocks at the trimmed real legislator files (raw text,
 * parsed exactly as production parses it). Call `MockYamlUtils.reset()` and
 * `MockXmlUtils.reset()` afterwards.
 */
export function mockLegislatorSources(): void {
  MockYamlUtils.setMockData(LEGISLATORS_CURRENT_URL, fixtureText("legislators/legislators-current.yaml"));
  MockYamlUtils.setMockData(LEGISLATORS_HISTORICAL_URL, fixtureText("legislators/legislators-historical.yaml"));
  MockYamlUtils.setMockData(LEGISLATORS_SOCIAL_URL, fixtureText("legislators/legislators-social-media.yaml"));
  MockXmlUtils.setMockData(SENATE_MEMBERS_URL, fixtureText("senate/cvc_member_data.xml"));
}

/**
 * An initialised `Legislators` over the real legislator fixtures. Needs
 * `CONGRESS_API_KEY` set (see `setupTestEnvironment`).
 *
 * @param fetchFunction Fetch for Congress.gov calls (fetch-mock in tests)
 * @param cacheDir Congress.gov cache directory (a temp dir)
 * @returns Legislators for the 119th Congress
 */
export async function fixtureLegislatorsApi(fetchFunction: typeof fetch, cacheDir: string): Promise<Legislators> {
  mockLegislatorSources();
  const api = new Legislators(119, fetchFunction, cacheDir, MockYamlUtils as never, undefined, MockXmlUtils as never);
  await api.initialize();
  return api;
}
