# @votedforus/votes

Vote-first data about the U.S. Congress for [votedfor.us](https://votedfor.us): every floor vote in the House and Senate on a bill, amendment, nomination or treaty (roll calls, voice votes and unanimous consent), with the official counts and, for roll calls, every member's position. Built from Congress.gov, senate.gov and [unitedstates/congress-legislators](https://github.com/unitedstates/congress-legislators). Every file names the official documents it came from, when they were retrieved, and the SHA-256 of each, so anyone can check it.

The package describes votes; it does not characterise them.

## Installation

```bash
npm install @votedforus/votes
```

## Configuration

### API Key Setup (Required)

This package requires a Congress.gov API key. Get your free API key at: https://api.congress.gov/sign-up/

#### Option 1: Using a `.env` file (Recommended)

Create a `.env` file in your project root:

```bash
CONGRESS_API_KEY=your-api-key-here
```

The CLI automatically loads `.env` files from the current directory and parent directories (up to 3 levels).

#### Option 2: Environment variable

```bash
export CONGRESS_API_KEY=your-api-key-here
```

#### Option 3: In Node.js code

```typescript
process.env.CONGRESS_API_KEY = 'your-api-key-here';
```

## Usage

### `vfu votes-sync`

```bash
npx vfu votes-sync --output src/data --summary data-pr.md
# small real run: at most 3 new roll calls per chamber, only their subjects, sync state untouched
npx vfu votes-sync --output /tmp/scratch --limit 3 --no-legislators
```

The first run for a Congress lists every bill and reads them from GovInfo's Bill Status bulk files (about a minute), fetching from Congress.gov only the bills it shows as newer; later runs fetch only what changed. The last full run is recorded in `{out}/votes-sync-state.json`, committed with the data, so `.cache/` is optional between runs. Nominations and treaties, with their Senate roll calls, are left out unless you pass `--nominations`. Before writing anything, seven checks run (positions match the official counts, every member was seated that day, every reference resolves, every roll call in the chamber indexes has a file, …). If one fails, nothing is written and the command exits 1.

### Output

```
{out}/votes-sync-state.json                    last full run per Congress
{out}/{congress}/votes/{voteId}.json          one per vote
{out}/{congress}/bills/{billId}.json          bills voted on: titles, CRS summaries, related bills, merged timeline, voteIds
{out}/{congress}/amendments/{id}.json
{out}/{congress}/nominations/{id}.json
{out}/{congress}/treaties/{id}.json
{out}/{congress}/rosters/{house|senate}.json  who held each seat, with dates and party
{out}/legislators/{bioguide}.json             one shape per member; portraits/ beside it
```

| Id | Example |
|----|---------|
| Roll call | `119-s-2-251` (`{congress}-{h\|s}-{session}-{roll}`) |
| Voice / unanimous consent | `119-s-20251008-s254-uc` (`{congress}-{h\|s}-{yyyymmdd}-{subject}-{vv\|uc}[-n]`) |
| Subjects | `119-hr-530`, `119-samdt-2307`, `119-pn-1272-16`, `119-treaty-5` |

Ids are permanent. Voice and unanimous-consent votes have no member list: `memberStatus: "noRecordedObjection"` applies to the voting members seated that day, per the roster.

### Library

```ts
import type { VoteFile, BillFile, RosterFile, LegislatorFile } from "@votedforus/votes/types";
import { parseVoteId, RosterIndex, getBillState, votesSync } from "@votedforus/votes";
```

Zod schemas for every file (`voteFileSchema`, `subjectFileSchema`, `rosterFileSchema`, `legislatorFileSchema`, …) are generated into `dist/types.zod.ts`.

## Development

Contributor and AI-agent orientation lives in [AGENTS.md](AGENTS.md): module map, data sources, domain rules, and the invariants that keep site URLs stable.

### Prerequisites

- Node.js 26 for development (`.nvmrc`). The published package supports Node 22.12 through 26 (`engines.node`).
- Read access to GitHub Packages for `@scottnath/devx` (shared release, test-runner and dependency-update tooling). `.npmrc` maps the `@scottnath` and `@votedforus` scopes to `https://npm.pkg.github.com`.

### Setup

```bash
nvm use
npm ci
```

### Checks

```bash
npm run verify     # build, types bundle, Zod schema, both typechecks, all tests — run before every commit
npm test           # all *.test.ts under src/, with coverage
npm run test:cli   # one suite (also test:api-congress, test:congress, test:legislators, test:utils)
```

Tests use Node's built-in runner (via `@scottnath/devx/test-runner`), `fetch-mock` for HTTP, trimmed copies of real responses in `src/fixtures/`, and `src/test-utils/temp-fs.ts` for filesystem fixtures in a real temporary directory. No test touches the network.

### Type Generation

```bash
npm run build:typesfile   # dist/types.bundle.d.ts
npm run build:schema      # dist/types.zod.ts: a Zod schema for every file votes-sync writes
```

### Dependencies and releases

Dependencies are updated by hand in a pull request, following [`@scottnath/devx`'s guide](https://github.com/scottnath/devx/blob/main/docs/dependency-updates.md) (see AGENTS.md, "Dependencies"). Releases are cut by semantic-release from Gitmoji commit subjects on `main`; merge without squashing.


## License

MIT
