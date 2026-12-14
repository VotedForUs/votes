# src/congress — votes, subjects, ids, checks

`CongressApi` (`congress-api.ts`) extends `Legislators`, so every instance loads legislator data first. It fetches one Congress's records and builds the vote-first files with the pure builders below.

| File | Role |
|------|------|
| `congress-api.ts` | `CongressApi`: `getSenateVoteMenu`, `getSenateRollCall`, `getHouseVoteList`, `getHouseRollCall`, `getSubjectActions`, `getSubject`, `listChangedSubjects`, `getCurrentCongressNumber` |
| `congress-api.types.ts` | Files written to disk: `VoteFile` (`RollCallVoteFile`, `UnrecordedVoteFile`), `SubjectFile` (`BillFile`, `AmendmentFile`, `NominationFile`, `TreatyFile`), `TimelineEntry`, `VoteRecordType`, `VoteResult`, `BillState` |
| `congress-raw-files.types.ts` | senate.gov vote menu and roll-call vote XML shapes |
| `ids.ts` | Vote and subject ids, built on `BILL_TYPES`, `AMENDMENT_TYPES` and `ChamberCodes` |
| `roll-calls.ts` | Roll-call builders: Senate menu + vote XML, House item + members |
| `actions.ts` | Merged timeline and voice/UC detection over `BillAction` |
| `subjects.ts` | Bill/amendment/nomination/treaty file builders from the raw details |
| `checks.ts` | The 7 checks run before `votes-sync` writes anything |
| `vote-normalize.ts` | Cast category, outcome, Senate dates |
| `bill-state.ts` | `getBillState` (from the latest action: `becameLaw`, `rejected`, else `inProgress`) |

## How it fetches

The fetch methods of `CongressApi` go through `AbstractCongressApi` (Congress.gov) or `this.xmlUtils` (senate.gov), and return provenance; the builders in the files above are pure and take the raw types.

| Method | Does |
|--------|------|
| `getSenateVoteMenu(session)` / `getSenateRollCall(session, n, { refresh })` | senate.gov XML (cached under `.cache/congress/senate/`; menus hourly); LIS → bioguide via `bioguideIdFromLisMemberId` |
| `getHouseVoteList(session)` / `getHouseRollCall(session, n, { refresh })` | Congress.gov `house-vote` (two requests per roll call: item for `votePartyTotal`, members for positions) |
| `getSubjectActions(ref)` / `getSubject(ref, opts, actions?)` | a subject's actions (one request decides whether it has votes), then detail and, for bills, titles, CRS summaries, related bills |
| `listChangedSubjects(kind, since)` | bills / nominations / treaties changed since the last run (`fromDateTime`), each with its list `updateDate` (a date for bills) |

### Ids (permanent URLs)

- Roll call: `{congress}-{h|s}-{session}-{roll}`, e.g. `119-s-2-251`.
- Voice / UC: `{congress}-{h|s}-{yyyymmdd}-{subjectToken}-{vv|uc}[-n]`, e.g. `119-s-20251008-s254-uc`; `n` numbers same-day votes of one kind in one chamber on one subject by action time, then wording.
- Subjects: `119-hr-530`, `119-samdt-2307`, `119-pn-1272-16`, `119-treaty-5`.

Changing `classifyUnrecorded`, `chamberOf` or the ordinal rule changes which voice/UC ids exist; do not without the human (check 6 flags votes that disappear).

### Rules the code depends on

- **Scope.** House rows with no legislation/amendment, or `voteType` "Quorum", are out. A Senate vote whose XML names no document or amendment is out (none in the 119th). Without `--nominations`, `votes-sync` also leaves out Senate menu rows whose measures are all nominations or treaties (`nominationsOnly`) and any roll call naming no bill or amendment. Blank Senate menu rows are en-bloc votes: their measures are under `<en_bloc><matter>`, and the vote XML repeats `<document>` (48 nominations in one vote).
- **Amendment votes** list the amendment first, then the measure it amends.
- **Blank Senate amendments.** Some Senate vote XML leaves `<amendment_number>` empty on a vote about an amendment (119-s-1-305, cloture on S.Amdt. 2307; 119-s-1-331, a point of order on S.Amdt. 2360). When the amendment's Congress.gov actions cite the roll call, `votes-sync` names the amendment on the vote (`linkAmendment`), and keeps that link when a re-fetched record still names none (`keepLinkedAmendments`).
- **Check 3 and departures.** The roll call is the record. A member on it whose roster seat ended the day before (congress-legislators ended David Scott's term 2026-04-21; the Clerk lists him Not Voting on 2026-04-22, the day he died) is a check 3 warning, not an error, and that seat's party is used for check 4.
- **Senate party counts** are derived from positions (`partyCounts.source`); House ones are official.
- **Voice/UC detection** reads chamber feeds only (Library of Congress copies are echoes), counts floor decisions that state an outcome, and skips housekeeping: reconsider, title amendments, discharges, "laid before", previous question, scheduling agreements, superseded voice votes ("demanded"). Nominations have no `sourceSystem`; the chamber comes from the subject. (v2's narrower rule missed "Passed Senate with an amendment by Unanimous Consent".)
- **Timeline merge** strips Library of Congress prefixes ("Passed/agreed to in House: ") and trailing Congressional Record citations before folding.
- **Corrections.** House: the list row's `updateDate` differs from `sourceUpdated`. Senate: votes from the last 14 days are re-fetched (the menu has no modify date). A re-fetched vote whose content changed gets `revision + 1`; one with only a new retrieval time is not rewritten.
- **Never delete a vote file.** A voice/UC vote whose action disappears upstream fails check 6.

### Known limits

- Voice/UC votes on amendments are found only for amendments that already have a file (named by a roll call).
