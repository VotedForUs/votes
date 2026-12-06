# src/congress — bills, recorded votes, vote ids

`CongressApi` (`congress-api.ts`) extends `Legislators`, so every instance loads legislator data first. It turns Congress.gov bill actions into `BillWithActions` objects whose actions carry fully populated `recordedVotes`.

| File | Role |
|------|------|
| `congress-api.ts` | `CongressApi` class + exported pure helpers (`getBillState`, `isVotePassed`, `isBillRejectedOrDead`, `shouldKeepAction`, `computeBillDateFields`) |
| `congress-api.types.ts` | Domain types: `BillWithActions`, `BillActionWithVotes`, `RecordedVoteWithVotes`, `VoteCast`, `VoteResult`, `BillState` |
| `congress-raw-files.types.ts` | senate.gov roll-call vote XML shape |
| `constants.ts` | `ACTION_CODES` |
| `mocks/mock-congress-api.ts` | `MockCongressApi` for CLI tests |

## What counts as a recorded vote

`actionHasRecordedVote(action)` (exported; `CongressApi.hasRecordedVotes` delegates to it) is the definition. After dropping Library of Congress actions (except `President` / `BecameLaw`, see `shouldKeepAction`), an action is a vote when any of these hold:

1. **Roll call** — the API put entries in `action.recordedVotes`.
2. **Senate unanimous consent** — text contains "without amendment by unanimous consent" and a Senate passage.
3. **House unanimous consent** — House Floor action, "without objection", "on passage", passed/agreed.
4. **Voice vote** — Floor action mentioning "voice vote" with an outcome, unless yeas and nays or a recorded vote was demanded.

Cases 2–4 get a synthetic `recordedVotes[0]` with `rollNumber: 0`, `url: ""`, `recordType` `"unanimous-consent"` or `"voice"`, `votes: {}` and `membersAtAction` (bioguide ids seated in that chamber on the action date, from YAML terms). **Never** invent per-member casts or tallies for them.

`vfu build-from-cache` (`src/cli/bills.ts`) imports the same function to decide which cached bills to rebuild. Never re-implement the check elsewhere: a narrower copy once dropped every voice-vote-only bill (a third of the site's bills) and deleted their files.

## Vote ids (permanent site URLs)

`populateRecordedVotes(actions, { congress, billType, billNumber })` assigns `id = {congress}-{BILLTYPE}-{billNumber}-{n}`. It walks actions in API order (newest first), collects every recorded vote (roll call **and** synthetic), reverses, and numbers from 1. Consequences:

- Adding a new kind of synthetic vote, or changing a detection rule so an older action starts or stops counting, renumbers later ids on that bill. Treat that as a 💥 change and coordinate with the site.
- New votes on a bill append (higher `n`) and do not move existing ids, as long as the detection rules are unchanged.

## Positions

- **House:** `/house-vote/.../members` (bioguide → cast) plus `/house-vote/...` for `result`, `voteQuestion`, `votePartyTotal`, `sourceDataURL`.
- **Senate:** the senate.gov XML at `recordedVote.url`, cached under `.cache/congress/senate/roll_call_votes/`. Members are identified by `lis_member_id`; `Legislators.bioguideIdFromLisMemberId` maps them. An unmapped LIS id drops that senator's position (logged as `ERROR: Could not find bioguide ID`). Party totals are counted from the XML.
- Casts are normalised to `Yea | Nay | Present | Not Voting`; results to `passed | rejected` (`normalizeVoteResult`).
- A failed fetch leaves the vote without `votes`/`result` and nothing retries it later.

## Fetch strategies

| Method | Strategy |
|--------|----------|
| `getBill` | info + actions + titles in parallel, optional vote population |
| `getBills` | full list, then per bill; `includeActions: 'votes'` fetches actions first and skips bills without votes |
| `getBillsWithVotes` (used by `vfu voted-bills[-sync]`) | read all cached list pages for previous `updateDate`s → refetch the full list with `forceRefresh` → process new/changed bills, plus `ensureOutputCoverage` backfill → drop bills still at introduction (`isAwaitingFirstFloorAction`) → actions → info + titles + votes |

**Skipping without fetching actions** (`isAwaitingFirstFloorAction`) is only allowed when the list row shows a bill introduced and referred **in its origin chamber** and nothing since. A latest action such as "Received in the Senate and Read twice and referred to the Committee…" means the House already voted. An earlier version skipped those, which dropped every House-passed bill waiting in a Senate committee.

**Backfill** (`ensureOutputCoverage`) only re-processes bills that are both missing on disk and listed in `.cache/congress/billsWithVotes-{congress}-{type}.json`, the record of bills known to have votes. That record only grows. It is first built from the output files already on disk, and only by a whole-list run with an output dir. Without it, every vote-less bill (about 19,000 in the 119th) would be refetched daily.

`getBillsWithVotes` sets `apiConfig.forceRefresh` for its whole loop, which also re-fetches immutable House vote data. Restore the original value in `finally` if you touch it.

## Bill state

`getBillState(bill)` reads only `latestAction.text`: `becameLaw` (became public law / signed by president), `rejected` (failed passage, veto, failed override, rejected cloture or motion to proceed/discharge), else `inProgress`. The site imports it; keep it a pure function of its argument.
