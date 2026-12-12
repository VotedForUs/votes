# src/legislators — legislator sources, rosters, legislator files

`Legislators` (`legislators.ts`) extends `AbstractCongressApi`. `initialize()` downloads and indexes the legislator source files; `CongressApi` extends it, so every `CongressApi` has them.

| File | Role |
|------|------|
| `legislators.ts` | `Legislators`: source URLs (`LEGISLATORS_*_URL`, `SENATE_MEMBERS_URL`), LIS ↔ bioguide, `getRoster`, `getLegislatorFile`, `getLegislatorSources` |
| `roster.ts` | `buildRoster` (seats per Congress, split at party switches, delegates non-voting) and `RosterIndex` (`seatOn`, `seatedOn`) |
| `legislator-file.ts` | `buildLegislatorFile`, `partyHistoryOf` |
| `normalize.ts` | `partyCode`, `foldName`, `congressDateRange`, `normalizeTermDate` |
| `legislators.types.ts` | Files written to disk: `Seat`, `RosterFile`, `LegislatorFile` (+ `LegislatorMemberFields` = `Pick<MemberInfo, …>`, `LegislatorSocial`) |
| `legislators-raw-files.types.ts` | YAML record shapes and the `cvc_member_data.xml` shape |

## Sources

| Source | Provides |
|--------|----------|
| `legislators-historical.yaml` + `legislators-current.yaml` | every member's terms, party per term and `party_affiliations` (mid-term switches), `id.lis`, other ids, names. Current overwrites historical for the same bioguide |
| `legislators-social-media.yaml` | official social accounts (names only; the numeric ids exceed a JSON number) |
| senate.gov `cvc_member_data.xml` | current senators' LIS ids (attribute `@_lis_member_id`) and bioguide ids |
| Congress.gov `/member/{bioguideId}` (via `fetchMemberInfo`, cached 7 days) | portrait (`depiction`), official website, `currentMember` |

The YAML and XML files are re-downloaded after `LEGISLATOR_SOURCES_MAX_AGE_MS` (12 h): newly seated senators appear upstream within days, and the site's CI restores `.cache/` daily.

## LIS → bioguide

Senate vote XML names members only by LIS id. `bioguideIdFromLisMemberId` reads a map built from YAML `id.lis` (including former senators, e.g. S440) and then the Senate XML. An unmapped LIS id fails check 1 for that vote.

## Rosters and legislator files

- `getRoster(chamber, congress?)`: one seat per stretch of one party, clipped to the Congress. A term ending on the first day of a Congress belongs to the previous one. `party_affiliations` split a seat (Kiley R → I on 2026-03-09; Congress.gov's `partyHistory` does not show it). AS, DC, GU, MP, PR and VI seats are `votingMember: false`. Senate seats carry the LIS id.
- `getLegislatorFile(bioguide, { today, legislatorsDir })`: names, terms, ids and social accounts from the YAML; portrait, website and `current` from `/member`. The portrait is downloaded once to `{legislatorsDir}/portraits/{id}.jpg`. A 404 from `/member` still yields a file.

## Tests

`roster.test.ts`, `legislator-file.test.ts` and `legislators.test.ts` run on trimmed real files (`src/fixtures/legislators/`, `src/fixtures/senate/cvc_member_data.xml`) through `MockYamlUtils` / `MockXmlUtils`, parsed as production parses them. The XML parser keeps attributes as `@_name` and text as `#text`.
