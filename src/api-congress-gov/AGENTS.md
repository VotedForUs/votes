# src/api-congress-gov — raw Congress.gov v3 access

`AbstractCongressApi` (`abstract-api.ts`) is the only place that talks to `https://api.congress.gov/v3`. It returns **unmodified** responses; interpretation belongs in `src/legislators/` and `src/congress/`.

| File | Role |
|------|------|
| `abstract-api.ts` | Base class: API key, cache config, call counter, one `protected fetch*` method per endpoint |
| `abstract-api.types.ts` | Response types for those endpoints, `BILL_TYPES`, `BillType` |
| `mocks/` | Canned responses (`congress-api-responses.ts`), fetch mock helpers. Test-only; excluded from the build |

## How calls work

- `makeCongressApiCall(endpoint, params?, configOverrides?)` → `makeCachedApiCall` in `src/utils/fetchUtils.ts`. It always sends `api_key` and `format=json` (the API's default format became XML in April 2026; never drop `format`).
- The cache file path is derived from the endpoint **and every param, including `undefined` ones** (`hr_fromDateTime-undefined_limit-250_offset-0_….json`). Incremental logic in `CongressApi` reads those files by prefix, so changing param names or which params are passed changes cache keys and resets incremental state.
- `fetchBillActions` paginates itself (250 per page) and also writes the merged result to the canonical `actions.json`, which `vfu build-from-cache` reads.
- Bill, action and title fetchers swallow errors and return `undefined` (logged). House vote and member fetchers throw.
- Constructor requires `CONGRESS_API_KEY` in the environment (tests call `setupTestEnvironment()` from `src/test-setup.ts`). The rate limit is 5,000 requests/hour per key; there is no retry or backoff here yet.

## Endpoints used

| Method | Endpoint | Used by |
|--------|----------|---------|
| `fetchBills` / `fetchBillsByType` | `/bill/{congress}[/{type}]` | bill lists, incremental `updateDate` comparison |
| `fetchBillInfo` / `fetchBillActions` / `fetchBillTitles` | `/bill/{congress}/{type}/{n}[/actions\|/titles]` | every bill written |
| `fetchHouseVoteDetails` / `fetchHouseVoteMembers` | `/house-vote/{congress}/{session}/{n}[/members]` | House roll-call positions |
| `fetchMembersByCongress` / `fetchMemberInfo` | `/member/congress/{congress}`, `/member/{bioguideId}` | legislators |
| `fetchHouseVotes`, `fetchMembers`, `fetchMember*Legislation`, `fetchCommittees`, `fetchNominations` | list endpoints | not used by the CLI today |

Senate votes do **not** come from here: Congress.gov has no Senate vote endpoint. See `src/congress/`.

## Changing this directory

- Check the endpoint against the official spec before adding or changing types: `Documentation/openapi.yaml` and `ChangeLog.md` in [LibraryOfCongress/api.congress.gov](https://github.com/LibraryOfCongress/api.congress.gov). Field names differ between list, item and member levels (`sessioNumber` typo at the list level, `bioguideID` vs `bioguideId`).
- Add the response to `mocks/congress-api-responses.ts` from a **real** response, then a test in `abstract-api.test.ts` using `fetch-mock`.
- Types here feed `src/types.ts` → `dist/types.zod.ts` → the site's content schemas. Renaming or narrowing a field is a breaking change for the site.
