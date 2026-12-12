# src/cli — `vfu` commands and on-disk output

`index.ts` wires commander commands to `votes-sync.ts` and `types.ts`. Run `npx tsx src/cli/index.ts <command> --help` for the authoritative flags.

| Command | Function | Writes |
|---------|----------|--------|
| `votes-sync` | `votesSync` (`votes-sync.ts`), files via `votes-store.ts` | `{out}/{congress}/votes\|bills\|amendments\|nominations\|treaties/{id}.json`, `{out}/{congress}/rosters/{house\|senate}.json`, `{out}/legislators/{bioguide}.json` + `portraits/`; `--summary` writes the data-PR Markdown |
| `types` | `processTypesFile` (`types.ts`) | strips module wrappers from the bundled `.d.ts` (part of `build:typesfile`) |

Anything you change here runs unattended against the site's data. Prefer a `--limit` run into a scratch `-o` directory and diff against the site's data. Output JSON is validated by the site with `types.zod.ts`: adding optional fields is safe; removing or renaming is 💥. The data-PR summary lists what changed and links each vote to its official source; it never characterises a vote.

## `votes-sync`

One `CongressApi` per Congress in play (the current one from `/congress/current`, plus the previous one for 90 days after a changeover). Steps: rosters → roll calls from the chamber indexes (new ones, plus corrections) → subjects named by changed roll calls or changed on Congress.gov since the last run (all on the first run) → legislator files → the 7 checks (`src/congress/checks.ts`). **A failed check writes nothing** and exits 1.

- `--limit N` is for small real runs: at most N new roll calls per chamber, only the subjects they name, and the state file is left alone.
- State: `{cache}/votes-sync-state.json` (last successful full run per Congress). Lose it and the next run lists every subject again (about 15,000 bill action requests, 3–4 hours at the rate limit).
- Files are written only when their content changes (`writeIfChanged`); a vote re-fetched with an unchanged body keeps its retrieval times (`keepRetrievalTimes`).
- `src/cli/votes-sync.test.ts` runs the whole pipeline offline on real responses from `src/fixtures/`. `src/cli/types-zod.test.ts` checks that `dist/types.zod.ts` has a schema for every file and accepts real ones.
- The `processTypesFile` bundle step once dropped every declaration after a one-line `/** … */` comment inside a module (it never closed the comment). Fixed; covered by a test.
