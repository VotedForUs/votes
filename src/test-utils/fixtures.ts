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
