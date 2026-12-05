# src/legislators — member data and LIS mapping

`Legislators` (`legislators.ts`) extends `AbstractCongressApi`. `initialize()` downloads and indexes the legislator source files; methods then merge them with Congress.gov member data.

| File | Role |
|------|------|
| `legislators.ts` | `Legislators` class; source URLs (`LEGISLATORS_*_URL`, `SENATE_MEMBERS_URL`) |
| `legislators.types.ts` | `Legislator` (merged), `LegislatorSmall` (what the site stores) |
| `legislators-raw-files.types.ts` | YAML record shapes and the `cvc_member_data.xml` shape |
| `mocks/` | `MockLegislators`, fixture data |

## Sources and what each contributes

| Source | Provides | Notes |
|--------|----------|-------|
| `legislators-historical.yaml` + `legislators-current.yaml` (unitedstates/congress-legislators) | every member's terms, party per term, `id.lis`, other ids, bio | Current overwrites historical for the same bioguide. Terms drive `membersAtAction` for UC/voice votes and the LIS map for former senators |
| `legislators-social-media.yaml` | `social` handles, fallback `thomas`/`govtrack` ids | merged into `legislator.id` |
| senate.gov `cvc_member_data.xml` | current senators: LIS id (attribute `@_lis_member_id`), `bioguideId`, office, committees. No phone or address | overrides YAML for the LIS map; `lis_member_id` falls back to YAML `id.lis` for former senators |
| Congress.gov `/member/congress/{congress}` | which members belong to the congress, list `updateDate` | drives incremental detail fetches |
| Congress.gov `/member/{bioguideId}` | the base `Legislator` object (name, party history, terms, depiction, address) | highest priority in `mergeLegislatorData` |

Merge priority (highest first): Congress.gov member → Senate XML → social YAML → legislators YAML.

## LIS → bioguide

Senate vote XML names members only by LIS id. `bioguideIdFromLisMemberId` reads a map built from YAML `id.lis` and then the Senate XML. A senator missing from both loses their positions on every Senate roll call it is used for. Newly seated senators appear in the upstream files within days, so the source files are re-downloaded after `LEGISLATOR_SOURCES_MAX_AGE_MS` (12 h) rather than cached forever — the site's CI restores `.cache/` daily. An unmapped LIS id still logs `ERROR: Could not find bioguide ID`; treat that as a data bug.

## Incremental member fetches (`getAllLegislators`)

1. Fetch `/member/congress/{congress}` with `forceRefresh` (new members always appear).
2. Compare each row's `updateDate` with `.cache/congress/memberUpdateDates-{congress}.json` from the previous run.
3. Fetch `/member/{id}` only for changed rows, rows whose JSON is missing under `legislatorDataDir`, or rows with no cache file; otherwise read the cached detail.

The list is the source of truth for who is processed. Members only in YAML (historical) are skipped for API calls.

## Pitfalls

- `getLatestTerm` sorts by start date; `latest_term.url` is the member's website, not an API URL.
- `getSenateBioguideIdsWithParty` / `getHouseBioguideIdsWithParty` scan every legislator since 1789 per call. Fine at today's volume; cache by date if UC/voice counts grow.
- `getLegislatorsByChamber/ByParty/ByState` call `getLegislator` (possibly the API) for every historical member that matches. Not used by the site.
- Model raw-file types and mocks on a real downloaded file. The XML parser (`src/utils/xml-utils.ts`) keeps attributes as `@_name` and text as `#text`.
