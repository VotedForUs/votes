# src/api-congress-gov — raw Congress.gov v3 access

`AbstractCongressApi` (`abstract-api.ts`) is the only place that talks to `https://api.congress.gov/v3`. It returns **unmodified** responses; interpretation belongs in `src/legislators/` and `src/congress/`.

| File | Role |
|------|------|
| `abstract-api.ts` | Base class: API key, cache config, call counter, one `protected fetch*` method per endpoint |
| `abstract-api.types.ts` | Response types for those endpoints, `BILL_TYPES` / `AMENDMENT_TYPES`, `Chamber`, `ChamberCodes`, `SourceRef` (provenance). Every type that describes a Congress.gov response lives here; other directories derive from these with `Pick` / indexed access |
| `mocks/` | Canned responses (`congress-api-responses.ts`), fetch mock helpers. Test-only; excluded from the build |

## How calls work

- `makeCongressApiCall(endpoint, params?, configOverrides?)` → `makeCachedApiCall` in `src/utils/fetchUtils.ts`. It always sends `api_key` and `format=json` (the API's default format became XML in April 2026; never drop `format`).
- The cache file path is derived from the endpoint **and every param, including `undefined` ones** (`hr_fromDateTime-undefined_limit-250_offset-0_….json`). Incremental logic in `CongressApi` reads those files by prefix, so changing param names or which params are passed changes cache keys and resets incremental state.
- `fetchBillActions` paginates itself (250 per page) and also writes the merged result to the canonical `actions.json`, which `vfu build-from-cache` reads.
- Bill, action and title fetchers swallow errors and return `undefined` (logged). House vote and member fetchers throw.
- Constructor requires `CONGRESS_API_KEY` in the environment (tests call `setupTestEnvironment()` from `src/test-setup.ts`).
- **Rate limit and retries.** 5,000 requests/hour per key: with the real `fetch`, requests from all instances are spaced `CONGRESS_API_MIN_INTERVAL_MS` (750 ms) apart (cache hits are not delayed; an injected test fetch is not throttled). 429, 403 and 5xx are retried up to 4 attempts (`src/utils/source-ref.ts`).
- **Provenance.** `collectSources(fn)` returns the `SourceRef` (URL without key, retrieval time, SHA-256 of the body as received) of every call made inside `fn`, cached or fetched. It follows the async context, so concurrent work is not mixed in. While collecting, a cached response written before provenance existed is re-fetched once.
- **Lists.** `fetchAllPages(endpoint, key, params, overrides)` pages a list endpoint (250 per page) until `pagination.next` is absent. Lists that change daily take `{ forceRefresh: true }`.

## Endpoints used

| Method | Endpoint | Used by |
|--------|----------|---------|
| `fetchBills` / `fetchBillsByType` | `/bill/{congress}[/{type}]` | bill lists, incremental `updateDate` comparison |
| `fetchBillInfo` / `fetchBillActions` / `fetchBillTitles` | `/bill/{congress}/{type}/{n}[/actions\|/titles]` | every bill written |
| `fetchHouseVoteDetails` / `fetchHouseVoteMembers` | `/house-vote/{congress}/{session}/{n}[/members]` | House roll-call positions |
| `fetchMembersByCongress` / `fetchMemberInfo` | `/member/congress/{congress}`, `/member/{bioguideId}` | legislators |
| `fetchHouseVotes` | `/house-vote/{congress}/{session}` (every page; `[]` on 404 before a session's first vote) | `votes-sync` House index |
| `fetchBillSummaries` / `fetchBillRelatedBills` | `/bill/.../summaries`, `/relatedbills` | `votes-sync` bill files |
| `fetchActions(subjectEndpoint)` | `{bill\|amendment\|nomination\|treaty}/.../actions` (every page; all share `BillAction`) | `votes-sync` voice/UC detection and timelines |
| `fetchAmendment` / `fetchNomination(n, part?)` / `fetchTreaty(n, suffix?)` | subject details. The treaty response is an **array** (one entry per part); `fetchTreaty` returns the first | `votes-sync` subject files |
| `fetchAllBills` / `fetchAllNominations` / `fetchAllTreaties` | lists, with `fromDateTime` for changes since the last run | `votes-sync` subject selection |
| `fetchCurrentCongress` | `/congress/current` (cached 12 h) | `votes-sync` Congress changeover |
| `fetchMembers`, `fetchMember*Legislation`, `fetchCommittees`, `fetchNominations` (one page) | list endpoints | not used by the CLI today |

Senate votes do **not** come from here: Congress.gov has no Senate vote endpoint. See `src/congress/`.

## Changing this directory

- Check the endpoint against the official spec before adding or changing types: `Documentation/openapi.yaml` and `ChangeLog.md` in [LibraryOfCongress/api.congress.gov](https://github.com/LibraryOfCongress/api.congress.gov). Field names differ between list, item and member levels (`sessioNumber` typo at the list level, `bioguideID` vs `bioguideId`).
- Add the response to `mocks/congress-api-responses.ts` or `src/fixtures/congress/` from a **real** response, then a test in `abstract-api.test.ts` using `fetch-mock`. Real responses have overturned types before: `ExtendedBillSummary` had `sponsors` as one object (it is an array) and its sub-lists as items (they are `{count, url}` links, `CongressApiLink`); `NominationInfo` had a `nominationNumber` that does not exist.
- ts-to-zod cannot convert `Uppercase<…>`, `typeof X[number]`, `NonNullable`, `Lowercase` or `Extract`, and a type that uses one is silently left out of `dist/types.zod.ts`, along with every type that depends on it. `BillTypes` (and so `BaseBillSummary` / `ExtendedBillSummary`) is already affected. Fields that hold an API value verbatim (e.g. `amendmentType`) are therefore `string`, with the allowed values named in the comment. `src/cli/types-zod.test.ts` checks that every file `votes-sync` writes has a schema.
- Types here feed `src/types.ts` → `dist/types.zod.ts` → the site's content schemas. Renaming or narrowing a field is a breaking change for the site.
