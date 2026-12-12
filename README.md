# @votedforus/votes

TypeScript library and CLI for fetching and analyzing U.S. Congressional floor votes from both House and Senate. Provides comprehensive access to Congress.gov API data with intelligent caching, vote details, and legislator information.


## Vote-first data (v3): `vfu votes-sync`

One file per vote (roll call, voice or unanimous consent), plus bills, amendments, nominations, treaties, rosters and legislators, each listing the official documents it came from. See [src/cli/AGENTS.md](src/cli/AGENTS.md) and [src/congress/AGENTS.md](src/congress/AGENTS.md).

```bash
CONGRESS_API_KEY=... npx vfu votes-sync --output src/data --summary data-pr.md
# small real run: at most 5 new roll calls per chamber, no legislator files
CONGRESS_API_KEY=... npx vfu votes-sync --output /tmp/scratch --limit 5 --no-legislators
```

The run stops before writing anything if one of the seven checks fails, and exits 1.

```ts
import type { VoteFile, BillFile, RosterFile, LegislatorFile } from "@votedforus/votes/types";
import { parseVoteId, RosterIndex } from "@votedforus/votes";
// Zod schemas for every file: voteFileSchema, subjectFileSchema, … in dist/types.zod.ts
```

## Features

- Fetch bills, votes, and legislator data from Congress.gov API
- Automatic pagination handling for large datasets
- Intelligent caching with permanent storage
- House and Senate vote details with member voting records
- Legislator data merging from multiple sources (API, YAML, XML)
- CLI tools for generating data files
- Full TypeScript support with comprehensive type definitions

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

## Programmatic API Usage

### CongressApi Class

The main class for fetching congressional data:

```typescript
import { CongressApi } from '@votedforus/votes';

// Initialize with default congressional term (119th Congress)
const api = new CongressApi();

// Or specify a different term
const api118 = new CongressApi(118);

// Get a bill with actions and votes
const bill = await api.getBill('hr', '1', 'votes', true);
// bill contains: bill details, actions with recorded votes, vote tallies

// Get all bills with recorded votes for a bill type
const hrBills = await api.getBillsWithVotes('hr');

// Get bills with various options
const bills = await api.getBills(
  'hr',        // billType (optional)
  'votes',     // includeActions: 'all' | 'votes' | 'none'
  true,        // includeVotes: fetch vote details
  { limit: 50 } // pagination options
);
```

### Legislators Class

For fetching and managing legislator data:

```typescript
import { Legislators } from '@votedforus/votes';

const legislators = new Legislators();

// Get all current legislators
const all = await legislators.getAllLegislators(true); // true = current members only

// Get a specific legislator by bioguide ID
const member = await legislators.getLegislator('P000197');

// Get legislators by chamber
const senators = await legislators.getLegislatorsByChamber('senate');
const representatives = await legislators.getLegislatorsByChamber('house');

// Get legislators by party or state
const democrats = await legislators.getLegislatorsByParty('D');
const texasLegislators = await legislators.getLegislatorsByState('TX');
```

### Type Exports

```typescript
import type {
  // Legislator types
  Legislator,
  LegislatorBio,
  LegislatorId,
  LegislatorSmall,
  
  // Bill types
  BaseBillSummary,
  ExtendedBillSummary,
  BillAction,
  BillWithActions,
  BillTitle,
  RecordedVote,
  
  // Vote types
  HouseRollCallVote,
  HouseVoteMember,
  SenateVote,
  ChamberVote,
  
  // Member types
  MemberInfo,
  MemberTerm,
} from '@votedforus/votes';
```

## CLI Commands

The package provides a CLI tool `vfu` (Voted For Us) for generating data files.

### Global CLI Installation

```bash
# Install globally
npm install -g @votedforus/votes

# Use the CLI
vfu legislators --help
vfu bills --help
```

### Running via npm scripts (from monorepo)

```bash
# From the monorepo root
npm run votes:legislators:generate
npm run votes:bills:generate
```

### Commands Reference

#### `vfu legislators` - Generate Legislators Data

Generates a JSON file containing legislator data merged from multiple sources.

```bash
vfu legislators [options]

Options:
  -o, --output <path>    Output file path (default: .cache/all-legislators.json)
  -a, --all-members      Include all members, not just current (default: false)
  -s, --small            Output reduced legislator data (default: false)
```

**Examples:**

```bash
# Generate current legislators with full data
vfu legislators

# Generate with reduced data format for smaller file size
vfu legislators --small --output ./legislators.json

# Include historical members
vfu legislators --all-members
```

#### `vfu bills` - Generate Bills Data

Fetches bills with optional filtering and vote data.

```bash
vfu bills [options]

Options:
  -o, --output <path>         Output file path (default: .cache/bills-{term}.json)
  -t, --term <number>         Congressional term (default: 119)
  -b, --bill-type <type>      Bill type filter (e.g., hr, s, hjres, sjres)
  --no-skip-cache             Use cache for API calls (default: skip cache)
  -s, --small                 Output reduced bill data (default: false)
  -a, --actions <type>        Include actions: "all", "votes", or "none" (default: votes)
  -v, --include-votes <type>  Include votes: "all", "only", or "none" (default: only)
  -l, --limit <number>        Limit number of bills to fetch
```

**Examples:**

```bash
# Get all HR bills with recorded votes
vfu bills --bill-type hr

# Get first 10 Senate bills with all actions
vfu bills --bill-type s --actions all --include-votes all --limit 10

# Get bills without vote details (faster)
vfu bills --bill-type hr --include-votes none
```

#### `vfu voted-bills` - Optimized Bills with Votes

Fetches only bills that have recorded votes, optimized for performance.

```bash
vfu voted-bills --bill-type <type> [options]

Options:
  -b, --bill-type <type>  Bill type (required: hr, s, hjres, sjres, etc.)
  -o, --output <path>     Output file path
  -t, --term <number>     Congressional term (default: 119)
  -s, --small             Output reduced bill data (default: true)
  --no-small              Output full bill data
  -l, --limit <number>    Limit number of bills
```

**Examples:**

```bash
# Get HR bills with recorded votes (reduced data)
vfu voted-bills --bill-type hr

# Get full bill data
vfu voted-bills --bill-type s --no-small

# Limit to 5 bills for testing
vfu voted-bills --bill-type hr --limit 5
```

#### `vfu bills-all` - Generate All Bill Types

Captures bills with recorded votes for all bill types in one command.

```bash
vfu bills-all [options]

Options:
  -o, --output <path>    Output directory path (default: .cache/)
  -t, --term <number>    Congressional term (default: 119)
  --no-skip-cache        Use cache for API calls
  -s, --small            Output reduced bill data (default: false)
  -l, --limit <number>   Limit per bill type
```

**Examples:**

```bash
# Generate all bill types
vfu bills-all

# Generate with limit for testing
vfu bills-all --limit 5 --small
```

#### `vfu types` - Process TypeScript Declarations

Processes TypeScript declaration files for publishing.

```bash
vfu types [options]

Options:
  -i, --input <path>   Input .d.ts file (default: ./dist/index.d.ts)
  -o, --output <path>  Output .d.ts file (default: ./dist/index.d.ts)
```

### Bill Types

The following bill types are supported:

| Type | Description |
|------|-------------|
| `hr` | House Resolution |
| `s` | Senate Bill |
| `hjres` | House Joint Resolution |
| `sjres` | Senate Joint Resolution |
| `hconres` | House Concurrent Resolution |
| `sconres` | Senate Concurrent Resolution |
| `hres` | House Simple Resolution |
| `sres` | Senate Simple Resolution |

## Data Sources

This package aggregates data from multiple sources:

1. **Congress.gov API** (`api.congress.gov/v3`)
   - Bills, actions, and titles
   - Member information
   - House vote details and member votes
   
2. **Senate.gov XML** (`senate.gov/legislative/LIS`)
   - Senate roll call vote XML files
   - Senate member data
   
3. **congress-legislators GitHub** (`github.com/unitedstates/congress-legislators`)
   - `legislators-current.yaml` - Current legislators
   - `legislators-social-media.yaml` - Social media handles

## Caching

The library uses intelligent caching to minimize API calls:

- **Cache Directory**: `.cache/` in the working directory
- **Congress API Cache**: `.cache/congress/` - mirrors API endpoint structure
- **Legislators Cache**: `.cache/legislators/` - YAML and XML source files
- **Senate Votes Cache**: `.cache/congress/senate/` - Senate XML vote files

Cache files are treated as permanent storage. Use `--no-skip-cache` in CLI commands to read from cache, or delete the `.cache/` directory to force fresh downloads.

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
npm test           # all *.test.ts under src/ and scripts/, with coverage
npm run test:cli   # one suite (also test:api-congress, test:congress, test:legislators, test:utils)
npm run deps:check # list available dependency updates, change nothing
```

Tests use Node's built-in runner (via `@scottnath/devx/test-runner`), `fetch-mock` for HTTP, and `src/test-utils/temp-fs.ts` for filesystem fixtures in a real temporary directory. No test touches the network.

### Type Generation

```bash
npm run build:typesfile   # dist/types.bundle.d.ts
npm run build:schema      # dist/types.zod.ts (copied into the site as src/types.zod.ts)
```

### Dependencies and releases

Dependencies are upgraded daily by `.github/workflows/deps-update.yml` (shared from `@scottnath/devx`), which opens one `deps/update` pull request after `npm run verify` passes. Releases are cut by semantic-release from Gitmoji commit subjects on `main`; merge without squashing.

## Architecture

```
./
├── index.ts                 # Main exports
├── src/
│   ├── api-congress-gov/    # Low-level Congress.gov API
│   │   ├── abstract-api.ts  # Base API class with raw endpoints
│   │   └── abstract-api.types.ts  # API response types
│   ├── congress/            # Higher-level Congress API
│   │   ├── congress-api.ts  # CongressApi class
│   │   └── congress-api.types.ts  # Domain types
│   ├── legislators/         # Legislator data management
│   │   ├── legislators.ts   # Legislators class
│   │   └── legislators.types.ts   # Legislator types
│   ├── cli/                 # CLI commands
│   │   ├── index.ts         # CLI entry point
│   │   ├── bills.ts         # Bills CLI logic
│   │   ├── legislators.ts   # Legislators CLI logic
│   │   └── types.ts         # Types CLI logic
│   ├── utils/               # Utilities
│   │   ├── fetchUtils.ts    # HTTP and caching
│   │   ├── xml-utils.ts     # XML downloading/parsing
│   │   └── yaml-utils.ts    # YAML downloading/parsing
│   └── types.ts             # Re-exports all types
└── package.json
```

## Class Hierarchy

```
AbstractCongressApi (base class)
└── Legislators (extends AbstractCongressApi)
    └── CongressApi (extends Legislators)
```

- **AbstractCongressApi**: Raw API calls to Congress.gov, caching, pagination
- **Legislators**: Legislator data management, YAML/XML sources, data merging
- **CongressApi**: High-level API for bills, votes, and legislators combined

## License

MIT
