# src/cli — `vfu` commands and on-disk output

`index.ts` wires commander commands to functions in `bills.ts`, `legislators.ts`, `changelog.ts` and `types.ts`. Run `npx tsx src/cli/index.ts <command> --help` for the authoritative flags; the table below is orientation only.

| Command | Function | Writes |
|---------|----------|--------|
| `legislators` | `getLegislators` (`legislators.ts`) | `{out}/{BIOGUIDE}.json` (small by default in the site); with `-i <dir>` downloads portraits and rewrites `depiction.imageUrl` to `/images/legislators/{file}` |
| `legislators-build-from-cache` | `buildLegislatorsFromCache` | per-legislator JSON from a cached array, no API |
| `bills` | `getBills` | one JSON array file (`-o`) |
| `voted-bills` / `voted-bills-sync` | `writeVotedBills` → `CongressApi.getBillsWithVotes` | `{out}/bills/{term}/{type}/{n}.json` for one / all `BILL_TYPES` |
| `bill` | `fetchOneBill` | refreshes one bill's cache; optional write |
| `build-from-cache` | `buildFromCache` | rebuilds every bill file from `.cache/congress` with no Congress.gov calls, and **deletes** bill files not produced by the run |
| `generate-change-summary` | `generateChangeSummary` (`changelog.ts`) | per-run changelog JSON, optional accumulated changelog, PR body markdown, `$GITHUB_STEP_SUMMARY` |
| `types` | `processTypesFile` (`types.ts`) | strips module wrappers from the bundled `.d.ts` (part of `build:typesfile`) |
| `votes-sync` | `votesSync` (`votes-sync.ts`), files via `votes-store.ts` | v3: `{out}/{congress}/votes\|bills\|amendments\|nominations\|treaties/{id}.json`, `{out}/{congress}/rosters/{house\|senate}.json`, `{out}/legislators/{bioguide}.json` + `portraits/`; `--summary` writes the data-PR Markdown |

`voted-bills*` and `build-from-cache` default to `--small` (`reduceBill` drops sponsors, cosponsors, committees, subjects, text versions, …). `--no-small` writes full objects.

## The site's daily workflow (VotedForUs/site `.github/workflows/daily-data-update.yml`)

restore `.cache/` → `vfu legislators -o src/data/legislators --congress 119 --images public/images/legislators` → `vfu voted-bills-sync -o src/data` (or `build-from-cache` when dispatched with `rebuild_from_cache`) → `vfu generate-change-summary` → save `.cache/` → PR with `☑️` commit, auto-merged.

Anything you change here runs unattended against production data the next morning. Prefer a `--limit` run into a scratch `-o` directory, then diff against the site's `src/data`.

## Rules for this directory

- **One definition of "has a vote".** `build-from-cache` decides which cached bills to rebuild with `actionHasRecordedVote` from `src/congress/congress-api.ts` (roll call, Senate UC, House UC, voice). Do not write a local variant: anything narrower silently drops bills and then deletes their files.
- Output JSON is consumed by the site's content collections, validated by `types.zod.ts`. Adding optional fields is safe; removing or renaming is 💥.
- `legislators` skips rewriting a file when only `updateDate` fields changed (`legislatorJsonWithoutUpdateDates`) to keep data PRs small. Keep that property when adding fields.
- `changelog.ts` takes `fs` and a git runner as parameters; tests pass a temp-dir sandbox and a fake git. Keep new functions injectable the same way.
- The PR body and changelog report what changed in the data; they must stay descriptive (counts, titles, links), not evaluative.

## `votes-sync` (v3)

One `CongressApi` per Congress in play (the current one from `/congress/current`, plus the previous one for 90 days after a changeover). Steps: rosters → roll calls from the chamber indexes (new ones, plus corrections) → subjects named by changed roll calls or changed on Congress.gov since the last run (all on the first run) → legislator files → the 7 checks (`src/congress/checks.ts`). **A failed check writes nothing** and exits 1.

- `--limit N` is for small real runs: at most N new roll calls per chamber, only the subjects they name, and the state file is left alone.
- State: `{cache}/votes-sync-state.json` (last successful full run per Congress). Lose it and the next run lists every subject again (about 15,000 bill action requests, 3–4 hours at the rate limit).
- Files are written only when their content changes (`writeIfChanged`); a vote re-fetched with an unchanged body keeps its retrieval times (`keepRetrievalTimes`).
- `src/cli/votes-sync.test.ts` runs the whole pipeline offline on real responses from `src/fixtures/`. `src/cli/types-zod.test.ts` checks that `dist/types.zod.ts` has a schema for every file and accepts real ones.
- The `processTypesFile` bundle step once dropped every declaration after a one-line `/** … */` comment inside a module (it never closed the comment). Fixed; covered by a test.
