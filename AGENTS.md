# AGENTS.md — `@votedforus/votes`

Orientation for AI agents (and humans in a hurry). Read this first, then the `AGENTS.md` in the directory you are changing. Trust source and `vfu --help` over `README.md` when they disagree.

## What this repo is

A TypeScript **library + CLI (`vfu`)** that turns Congress.gov, senate.gov and `unitedstates/congress-legislators` data into per-bill and per-legislator JSON for [votedfor.us](https://votedfor.us). It is published to GitHub Packages as `@votedforus/votes` and has one real consumer, [`VotedForUs/site`](https://github.com/VotedForUs/site), which:

- runs `vfu legislators`, `vfu voted-bills-sync`, `vfu build-from-cache` and `vfu generate-change-summary` in its daily data workflow, restoring `.cache/` between runs;
- imports runtime helpers (`isVotePassed`, `getBillState`) from `@votedforus/votes`;
- imports types (`RecordedVoteWithVotes`, `BillActionWithVotes`, `LegislatorSmall`, `BILL_TYPES`, …) from `@votedforus/votes/types`;
- validates its content collections with `src/types.zod.ts`, a copy of this repo's `dist/types.zod.ts`.

v3 adds `vfu votes-sync`: one file per vote plus subjects, rosters and legislators. Its types are in the existing types files (so in `@votedforus/votes/types` and `dist/types.zod.ts`), its Congress.gov calls in `AbstractCongressApi`, its builders in `src/congress/` and `src/legislators/`. The site's redesign branch moves to it; the bill-first commands are then removed.

So **`exports`, the CLI flags, the JSON shapes written to disk, and the vote `id` format are the public API.** Changing any of them is a 💥 change and needs a matching site change.

VotedFor.Us is a **neutral observer**: it publishes how members voted and the official counts. Do not add code that characterises votes (for example "voted against their party"). If a feature seems to need such a calculation, stop and raise it with the human.

## Map

| Path | What it is | Details |
|------|------------|---------|
| `index.ts` | Package barrel (`@votedforus/votes`) | Re-exports classes, helpers and a subset of types |
| `src/types.ts` | Full type barrel (`@votedforus/votes/types`) | Input to `build:typesfile` → Zod schema |
| `src/api-congress-gov/` | `AbstractCongressApi`: raw, unmodified Congress.gov v3 calls + response types | [AGENTS.md](src/api-congress-gov/AGENTS.md) |
| `src/legislators/` | `Legislators`: merges Congress.gov `/member` with YAML + Senate XML; LIS→bioguide mapping | [AGENTS.md](src/legislators/AGENTS.md) |
| `src/congress/` | `CongressApi`: bills, actions, recorded votes (roll call, UC, voice), vote ids, bill state | [AGENTS.md](src/congress/AGENTS.md) |
| `src/cli/` | `vfu` commands, file layout on disk, change summaries | [AGENTS.md](src/cli/AGENTS.md) |
| `src/utils/` | Cached fetch, YAML/XML download + parse, cache paths | [AGENTS.md](src/utils/AGENTS.md) |
| `src/fixtures/` | Trimmed copies of real Congress.gov, senate.gov and congress-legislators responses | — |
| `src/test-utils/` | `createTempFs()` — real temp-dir filesystem fixtures for tests; `fixtures.ts` loaders | [temp-fs.ts](src/test-utils/temp-fs.ts) |
| `scripts/` | `generate-change-summary.ts` (thin wrapper over `src/cli/changelog.ts`); `summarize-changes.ts` is legacy and unused | — |
| `.github/workflows/` | `ci.yml` (verify on 26 + Node 22/24 compat + actionlint), `release.yml`, `deps-update.yml` | below |

Class chain: `AbstractCongressApi` → `Legislators` → `CongressApi`. Every `CongressApi` therefore loads legislator data on `initialize()`.

## Data sources

| Data | Source | Fetched by |
|------|--------|-----------|
| Bills, actions, titles | Congress.gov `/bill/{congress}/{type}[/{n}[/actions\|/titles]]` | `AbstractCongressApi` |
| House roll-call positions | Congress.gov `/house-vote/{congress}/{session}/{n}` and `/members` | `AbstractCongressApi` |
| Senate roll-call positions | senate.gov LIS XML at the URL in each action's `recordedVotes[].url` | `CongressApi` via `XmlUtils` |
| Members (detail) | Congress.gov `/member/congress/{congress}` + `/member/{bioguideId}` | `Legislators` |
| Terms, LIS ids, social | `legislators-current.yaml`, `legislators-historical.yaml`, `legislators-social-media.yaml` from `unitedstates/congress-legislators` | `Legislators` via `YamlUtils` |
| Current senators' LIS ids, offices, committees | senate.gov `cvc_member_data.xml` | `Legislators` via `XmlUtils` |

Congress.gov has **no Senate vote endpoint** (checked against its ChangeLog, December 2026). Senate vote XML identifies members only by LIS id, so the YAML/XML legislator files remain necessary to attach Senate positions to bioguide ids.

## Commands

Node 26 for development (`.nvmrc`); the package supports **Node 22.12–26** (`engines.node`, enforced by the CI matrix). Install with `npm ci` (needs GitHub Packages read access for `@scottnath/devx`).

| Command | Does |
|---------|------|
| `npm run verify` | **Run before every commit.** build → `build:typesfile` → `build:schema` → typecheck src → typecheck tests → `npm test` |
| `npm test` | Every `*.test.ts` under `src/` and `scripts/`, via `@scottnath/devx/test-runner`, with coverage |
| `npm run test:cli` (`:api-congress`, `:congress`, `:legislators`, `:utils`) | One suite |
| `npm run build:typesfile` / `build:schema` | `dist/types.bundle.d.ts` → `dist/types.zod.ts` (the site copies the latter) |
| `npm run deps:check` | List available dependency updates |
| `npx tsx src/cli/index.ts <cmd> --help` | Run the CLI from source |

The CLI needs `CONGRESS_API_KEY` (loaded from `.env` in cwd or up to three parents). There is **no dry-run**: use `-l/--limit` for small real runs, and point `-o` at a scratch directory.

## Rules

0. **Single source of truth.** A type that describes an API response lives in `abstract-api.types.ts` (or `*-raw-files.types.ts` for YAML/XML); everything else derives from it (`Pick`, indexed access, the const arrays `BILL_TYPES` / `AMENDMENT_TYPES`). Every Congress.gov call goes through `AbstractCongressApi`; every download through `src/utils`. Extend an existing method or type instead of writing a parallel one.
1. **Verify before committing.** `npm run verify` must pass; CI runs it on every PR and before every release.
2. **Gitmoji commits decide the release** (`@scottnath/devx/npm` preset): 💥 major, ✨/🆕 minor, a curated patch list (⬆️ 🐛 ♻️ 🔧 🔥 📝 ✅ ⚡️ …), anything else (👷 🚨 💚 …) no release. The full list is `node_modules/@scottnath/devx/release-rules.mjs`. Never write 🔖 by hand. See `node_modules/@scottnath/devx/docs/how-to-write-a-commit.md`.
3. **Merge without squashing.** semantic-release reads each commit; squashing loses release types and the dependency lines in the changelog.
4. **Vote `id`s are permanent URLs.** Format `{congress}-{BILLTYPE}-{billNumber}-{n}`, where `n` counts every recorded vote on the bill (roll call, UC and voice) **oldest = 1**. Anything that changes which actions count as votes, or their order, renumbers existing ids and breaks site links. See [src/congress/AGENTS.md](src/congress/AGENTS.md).
5. **Do not fabricate positions.** UC and voice votes carry `membersAtAction` (who was seated) and empty `votes`. Never invent per-member casts or tallies.
6. **Tests never touch the network or the real repo tree.** HTTP through `fetch-mock` or the `MockCongressApi`/`MockYamlUtils`/`MockXmlUtils` classes; files through `createTempFs()`. Tests live next to code (`foo.ts` ↔ `foo.test.ts`). New logic needs a test.
7. **Mocks must match the real feed.** Test fixtures that model an external format (Congress.gov JSON, senate.gov XML, YAML) must be copied from a real response, not written from the TypeScript type. A type and a mock that agree with each other but not with the feed hide bugs (this happened with `cvc_member_data.xml`).
8. **JSDoc on every exported or changed function.** Relative imports use `.js` extensions (NodeNext).
9. **Keep docs in step.** Update the directory `AGENTS.md` when you change what it describes, and `README.md` when consumer usage changes.
10. **Confirm before large refactors** — especially anything touching vote ids, output JSON shape, or the class hierarchy. Prefer offering the human a short multiple-choice question.

## Caching (read before touching fetch code)

- `.cache/` under the **current working directory** (the site's repo root in CI). `.cache/congress/` mirrors API paths; `.cache/legislators/` holds the YAML/XML source files; Senate vote XML lives under `.cache/congress/senate/roll_call_votes/`.
- Entries **never expire**, except the legislator source files (YAML + `cvc_member_data.xml`), which are re-downloaded once they are older than `LEGISLATOR_SOURCES_MAX_AGE_MS` (12 h), falling back to the cached copy if the download fails. `skipCache` = no read, no write. `forceRefresh` = no read, still write (used for list endpoints in incremental runs).
- Incremental runs compare the fresh Congress.gov list (`updateDate`) with the **previous cached list**, not with the site's committed JSON. `ensureOutputCoverage` / `legislatorDataDir` backfill anything missing on disk.
- The site's CI restores `.cache/` from the previous run, so anything that is cached forever is effectively frozen in production. Give any source that can change after first download a `maxAgeMs`.

## Dependencies

- Upgraded daily by `.github/workflows/deps-update.yml`, which calls the reusable workflow in `scottnath/devx`: `ncu --doctor` tries every upgrade against `npm run verify`, then one `deps/update` PR is opened with a changelog-ready ⬆️ commit. Do not hand-edit dependency versions; run `npm run deps:check` to see what is pending.
- `.ncurc.json` holds packages back. **Held:** `typescript` at 6.x — TypeScript 7 removed `--outFile` and AMD output, which `build:typesfile` uses to produce the single declaration file `ts-to-zod` reads. Unblocking it means replacing that bundling step.
- Runtime `dependencies` use `^` ranges (consumers dedupe); `@scottnath/devx` is a devDependency and brings semantic-release, the test runner and the dependency-update script.
- The repo needs "Allow GitHub Actions to create and approve pull requests" for the dependency PR, and `GITHUB_TOKEN` must be able to read the `@scottnath/devx` package.

## Known sharp edges

- `CacheConfig.getRootCacheDir()` calls `require()` inside ESM; it always throws and falls back to `process.cwd()/.cache`. Harmless today, but the workspace-root search is dead code.
- `getBillsWithVotes` decides what to fetch from the list row alone (`isAwaitingFirstFloorAction`) and backfills from `billsWithVotes-{congress}-{type}.json`. Read [src/congress/AGENTS.md](src/congress/AGENTS.md) before changing either: both have dropped real votes before.
- `CongressApi.getBillsWithVotes` sets `apiConfig.forceRefresh = true` for the whole per-bill loop, so House vote detail/member calls for every changed bill are re-fetched even though recorded votes never change.
- `reduceBill` and `populateRecordedVotes` mutate their inputs.
- `getLegislatorsByChamber/ByParty/ByState` walk every legislator since 1789 and may call the member API for each. They are not used by the site.
- `build:typesfile` writes `dist/types.bundle.d.ts` via `tsc --ignoreConfig`; if a TypeScript upgrade ever emits stray `src/**/*.d.ts` files, delete them — they shadow the sources.
