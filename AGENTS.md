# AGENTS.md — `@votedforus/votes`

Orientation for AI agents (and humans in a hurry). Read this first, then the `AGENTS.md` in the directory you are changing. Trust source and `vfu --help` over `README.md` when they disagree.

## What this repo is

A TypeScript **library + CLI (`vfu`)** that turns Congress.gov, senate.gov and `unitedstates/congress-legislators` data into **vote-first JSON** for [votedfor.us](https://votedfor.us): one file per vote (roll call, voice, unanimous consent), plus files for the bills, amendments, nominations and treaties voted on, per-Congress rosters and one file per legislator. Every file lists the official documents it came from (URL, retrieval time, SHA-256). It is published to GitHub Packages as `@votedforus/votes` and has one consumer, [`VotedForUs/site`](https://github.com/VotedForUs/site), which:

- runs `vfu votes-sync` in its data workflow (the sync state is committed with the data; restoring `.cache/` between runs is optional);
- imports the file types from `@votedforus/votes/types` and helpers (`parseVoteId`, `RosterIndex`, `getBillState`, …) from `@votedforus/votes`;
- validates the files with the schemas in this repo's `dist/types.zod.ts`.

So **`exports`, the CLI flags, the JSON shapes written to disk, and the vote and subject id formats are the public API.** Changing any of them is a 💥 change and needs a matching site change.

VotedFor.Us is a **neutral observer**: it publishes how members voted and the official counts. Do not add code that characterises votes (for example "voted against their party"). If a feature seems to need such a calculation, stop and raise it with the human.

## Map

| Path | What it is | Details |
|------|------------|---------|
| `index.ts` | Package barrel (`@votedforus/votes`) | Re-exports classes, helpers and a subset of types |
| `src/types.ts` | Full type barrel (`@votedforus/votes/types`) | Input to `build:typesfile` → Zod schema |
| `src/api-congress-gov/` | `AbstractCongressApi`: raw, unmodified Congress.gov v3 calls + response types | [AGENTS.md](src/api-congress-gov/AGENTS.md) |
| `src/legislators/` | `Legislators`: YAML + senate.gov member data → rosters, legislator files, LIS→bioguide mapping | [AGENTS.md](src/legislators/AGENTS.md) |
| `src/congress/` | `CongressApi`: roll calls, voice/UC votes, subjects, timelines, ids, the 7 checks | [AGENTS.md](src/congress/AGENTS.md) |
| `src/cli/` | `vfu votes-sync` (orchestrator, file layout, data-PR summary) and the `types` build step | [AGENTS.md](src/cli/AGENTS.md) |
| `src/govinfo/` | GovInfo Bill Status bulk data → the API's own bill and amendment types | [AGENTS.md](src/govinfo/AGENTS.md) |
| `src/utils/` | Cached fetch, YAML/XML/zip download + parse, cache paths | [AGENTS.md](src/utils/AGENTS.md) |
| `src/fixtures/` | Trimmed copies of real Congress.gov, senate.gov and congress-legislators responses | — |
| `src/test-utils/` | `createTempFs()` — real temp-dir filesystem fixtures for tests; `fixtures.ts` loaders | [temp-fs.ts](src/test-utils/temp-fs.ts) |
| `.github/workflows/` | `ci.yml` (verify on 26 + Node 22/24 compat + actionlint), `release.yml` | below |

Class chain: `AbstractCongressApi` → `Legislators` → `CongressApi`. Every `CongressApi` therefore loads legislator data on `initialize()`.

## Data sources

| Data | Source | Fetched by |
|------|--------|-----------|
| House roll calls | Congress.gov `/house-vote/{congress}/{session}[/{n}[/members]]` | `CongressApi` via `AbstractCongressApi` |
| Senate roll calls | senate.gov `vote_menu_{congress}_{session}.xml` and each vote's XML | `CongressApi` via `XmlUtils` |
| Bills, amendments, nominations, treaties (detail, actions, titles, CRS summaries, related bills) | Congress.gov | `CongressApi` via `AbstractCongressApi` |
| The same bill and amendment data in bulk, one zip per bill type (trails the API by hours; the API stays the source of truth) | GovInfo Bill Status `BILLSTATUS-{congress}-{type}.zip` | `downloadBillStatus` via `ZipUtils` |
| Members: portrait, website, serving today | Congress.gov `/member/{bioguideId}` | `Legislators` via `AbstractCongressApi` |
| Terms, party history (incl. mid-term switches), LIS and other ids, social accounts | `legislators-current.yaml`, `legislators-historical.yaml`, `legislators-social-media.yaml` (unitedstates/congress-legislators) | `Legislators` via `YamlUtils` |
| Current senators' LIS ids | senate.gov `cvc_member_data.xml` | `Legislators` via `XmlUtils` |

Congress.gov has **no Senate vote endpoint** (checked against its ChangeLog, December 2026). Senate vote XML identifies members only by LIS id, so the YAML/XML legislator files are needed to attach Senate positions to bioguide ids.

## Commands

Node 26 for development (`.nvmrc`); the package supports **Node 22.12–26** (`engines.node`, enforced by the CI matrix). Install with `npm ci` (needs GitHub Packages read access for `@scottnath/devx`).

| Command | Does |
|---------|------|
| `npm run verify` | **Run before every commit.** build → `build:typesfile` → `build:schema` → typecheck src → typecheck tests → `npm test` |
| `npm test` | Every `*.test.ts` under `src/` and `scripts/`, via `@scottnath/devx/test-runner`, with coverage |
| `npm run test:cli` (`:api-congress`, `:congress`, `:legislators`, `:utils`) | One suite |
| `npm run build:typesfile` / `build:schema` | `dist/types.bundle.d.ts` → `dist/types.zod.ts` (the site copies the latter) |
| `npm outdated` | List available dependency updates |
| `npx tsx src/cli/index.ts <cmd> --help` | Run the CLI from source |

The CLI needs `CONGRESS_API_KEY` (loaded from `.env` in cwd or up to three parents). There is **no dry-run**: `vfu votes-sync -l 3 -o /tmp/scratch` is a small real run (3 new roll calls per chamber, only their subjects, sync state untouched).

## Rules

0. **Single source of truth.** A type that describes an API response lives in `abstract-api.types.ts` (or `*-raw-files.types.ts` for YAML/XML); everything else derives from it (`Pick`, indexed access, the const arrays `BILL_TYPES` / `AMENDMENT_TYPES`). Every Congress.gov call goes through `AbstractCongressApi`; every download through `src/utils`. Extend an existing method or type instead of writing a parallel one.
1. **Verify before committing.** `npm run verify` must pass; CI runs it on every PR and before every release.
2. **Gitmoji commits decide the release** (`@scottnath/devx/npm` preset): 💥 major, ✨/🆕 minor, a curated patch list (⬆️ 🐛 ♻️ 🔧 🔥 📝 ✅ ⚡️ …), anything else (👷 🚨 💚 …) no release. The full list is `node_modules/@scottnath/devx/release-rules.mjs`. Never write 🔖 by hand. See `node_modules/@scottnath/devx/docs/how-to-write-a-commit.md`.
3. **Merge without squashing.** semantic-release reads each commit; squashing loses release types and the dependency lines in the changelog.
4. **Vote ids are permanent URLs.** Roll call `{congress}-{h|s}-{session}-{roll}`; voice/UC `{congress}-{h|s}-{yyyymmdd}-{subjectToken}-{vv|uc}[-n]`. Changing which actions count as voice/UC votes, or how same-day ones are numbered, changes ids and breaks site links. A vote file is never deleted. See [src/congress/AGENTS.md](src/congress/AGENTS.md).
5. **Do not fabricate positions.** Voice and UC votes have no member list: `memberStatus: "noRecordedObjection"` applies to the voting members seated that day (from the roster). Never invent per-member casts or tallies.
6. **Tests never touch the network or the real repo tree.** HTTP through `fetch-mock` or the `MockCongressApi`/`MockYamlUtils`/`MockXmlUtils` classes; files through `createTempFs()`. Tests live next to code (`foo.ts` ↔ `foo.test.ts`). New logic needs a test.
7. **Mocks must match the real feed.** Test fixtures that model an external format (Congress.gov JSON, senate.gov XML, YAML) must be copied from a real response, not written from the TypeScript type. A type and a mock that agree with each other but not with the feed hide bugs (this happened with `cvc_member_data.xml`).
8. **JSDoc on every exported or changed function.** Relative imports use `.js` extensions (NodeNext).
9. **Keep docs in step.** Update the directory `AGENTS.md` when you change what it describes, and `README.md` when consumer usage changes.
10. **Confirm before large refactors** — especially anything touching vote ids, output JSON shape, or the class hierarchy. Prefer offering the human a short multiple-choice question.

## Caching (read before touching fetch code)

- `.cache/` under the **current working directory** (the site's repo root in CI), restored between the site's runs. `.cache/congress/` mirrors Congress.gov paths and holds senate.gov XML under `senate/`; `.cache/legislators/` holds the YAML/XML legislator sources. The last full run per Congress is recorded in the data directory (`votes-sync-state.json`), not here, so losing `.cache/` costs time, not state.
- Each cached document has a `.source` sidecar with its provenance. A cached copy without one is re-fetched when provenance is needed.
- Entries never expire unless the caller gives a `maxAgeMs` (legislator sources 12 h, `/member` 7 days, `/congress/current` 12 h, Senate vote menus 1 h). Changing lists are fetched with `forceRefresh`. Anything cached forever is frozen in production, so give any source that can change a `maxAgeMs`.
- Bill data on a first or large run comes from GovInfo's Bill Status zips (never cached; downloaded fresh, ~45 s), reconciled against Congress.gov's bill list. Subjects fetched from the API are fetched fresh.
- Recorded roll calls are fixed once published; corrections are caught by re-fetching (House `updateDate`, Senate votes from the last 14 days).

## Dependencies

- **Updated by hand**, in a pull request, following [`@scottnath/devx`'s guide](https://github.com/scottnath/devx/blob/main/docs/dependency-updates.md): `npm outdated`, read the release notes, check peer ranges, `npm install`, fix what breaks in the same PR, `npm run verify`. Never `--force` or `--legacy-peer-deps`.
- Commit as `⬆️ Update dependencies` with one `- name: from → to` line per changed direct dependency in the body; the devx release preset turns those lines into the changelog. Use 💥 instead when consumers must change something (for example a raised Node floor).
- Runtime `dependencies` use `^` ranges so consumers dedupe. `@scottnath/devx` is a devDependency and brings semantic-release and the test runner.
- **Held:** `typescript` at 6.x — TypeScript 7 removed `--outFile` and AMD output, which `build:typesfile` uses to produce the single declaration file `ts-to-zod` reads. Unblocking it means replacing that bundling step.
- `GITHUB_TOKEN` must be able to read the `@scottnath/devx` package.

## Known sharp edges

- `CacheConfig.getRootCacheDir()` calls `require()` inside ESM; it always throws and falls back to `process.cwd()/.cache`. Harmless, but the workspace-root search is dead code.
- ts-to-zod silently drops a type it cannot convert (`Uppercase`, `typeof X[number]`, `NonNullable`, `Extract`) and every type that uses it, and makes an inline optional `prop?: Pick<…>` required. Name such a `Pick`; `src/cli/types-zod.test.ts` checks the file schemas.
- `build:typesfile` writes `dist/types.bundle.d.ts` via `tsc --ignoreConfig`; if a TypeScript upgrade ever emits stray `src/**/*.d.ts` files, delete them — they shadow the sources.
