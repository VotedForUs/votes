# v3 vote-first pipeline (`vfu votes-sync`)

This file covers `src/model/`, `src/sources/`, `src/build/`, `src/checks/` and `src/sync/`. They replace the bill-first `CongressApi` path. The spec is the "VotedFor.Us vote data spec (v2, vote-first)" doc.

## Flow

```
rosters (YAML + cvc_member_data.xml)
  → roll calls  (Senate vote menus + vote XML; House house-vote list + item + members)
  → subjects    (named by new/corrected roll calls, or changed on Congress.gov since the last run)
      actions → voice/UC votes + merged timeline → bill / amendment / nomination / treaty files
  → legislators (YAML + /member, portrait downloaded once)
  → checks (7)  → write only if no check failed
```

| Path | What it is |
|------|------------|
| `src/model/types.ts` | The files written to disk. Public API. Change it → `npm run build:zod` (regenerates `types.zod.ts`; a test fails if you forget) |
| `src/model/ids.ts` | Vote and subject ids. **Ids are permanent URLs** |
| `src/model/normalize.ts` | Cast categories, outcomes, Senate dates, party codes |
| `src/model/status.ts` | `getBillState` (also re-exported by v2 `congress-api.ts`) |
| `src/sources/client.ts` | `SourceClient`: cache + provenance (`url`, `retrieved`, `sha256`), retries (403/429/5xx), per-host throttle (Congress.gov 750 ms) |
| `src/sources/senate.ts` / `house.ts` | Chamber indexes and roll-call builders |
| `src/build/rosters.ts` | Seats per Congress, split at party switches; LIS → bioguide |
| `src/build/actions.ts` | Timeline merge and voice/UC detection |
| `src/build/subjects.ts` | Subject fetchers and file builders |
| `src/build/legislators.ts` | Legislator files |
| `src/checks/checks.ts` | The 7 checks |
| `src/sync/store.ts` / `sync.ts` | File layout, write-if-changed, revisions; the orchestrator |
| `src/cli/votes-sync.ts` | CLI options and the data-PR summary |

## Ids

- Roll call: `{congress}-{h|s}-{session}-{roll}`, e.g. `119-s-2-251`.
- Voice / UC: `{congress}-{h|s}-{yyyymmdd}-{subjectToken}-{vv|uc}[-n]`, e.g. `119-s-20251008-s254-uc`. `n` numbers same-day votes of one kind in one chamber on one subject by action time, then wording.
- Subjects: `119-hr-530`, `119-samdt-2307`, `119-pn-1272-16`, `119-treaty-5`.

Changing `classifyUnrecorded`, `chamberOf` or the ordinal rule changes which voice/UC ids exist. Do not do it without the human: check 6 will flag votes that disappear.

## Rules the code depends on

- **Scope.** House rows with no legislation/amendment, or `voteType` "Quorum", are out. A Senate vote whose XML names no document or amendment is out (none in the 119th). Every Senate menu row is otherwise in. Blank menu rows are en-bloc votes, with their measures under `<en_bloc><matter>`.
- **En-bloc Senate votes** repeat `<document>`, so a vote can have dozens of nomination subjects.
- **Amendment votes** list the amendment first, then the measure it amends.
- **House roll calls take two requests** (item for `votePartyTotal`, members for positions). Senate party counts are derived from positions (`partyCounts.source`).
- **Voice/UC detection** reads chamber feeds only (Library of Congress copies are echoes). It counts floor decisions that state an outcome, and skips housekeeping: reconsider, title amendments, discharges, "laid before", previous question, scheduling agreements, superseded voice votes ("demanded"). Nominations have no `sourceSystem`; the chamber comes from the subject.
- **Timeline merge** strips Library of Congress prefixes ("Passed/agreed to in House: ") and trailing Congressional Record citations before folding.
- **Revisions.** A re-fetched vote whose content changed gets `revision + 1`. One that only has a new retrieval time is not rewritten.
- **Corrections.** House: the list row's `updateDate` differs from `sourceUpdated`. Senate: votes from the last 14 days are re-fetched (the menu has no modify date).
- **Never delete a vote file.** A voice/UC vote whose action disappears upstream fails check 6 instead.

## Known limits

- Voice/UC votes on amendments are found only for amendments that already have a file (named by a roll call).
- The first run lists every bill and fetches each bill's actions (about 15,000 requests: 3–4 hours at the Congress.gov rate limit). Later runs fetch only subjects changed since the last run (state in `{cache}/votes-sync-state.json`).
- Legislator records are refreshed weekly; portraits are downloaded once.

## Tests

Every fixture under `src/fixtures/` is a trimmed copy of a real response (see the note at the top of each file). `src/sync/sync.test.ts` runs the whole pipeline offline against them.
