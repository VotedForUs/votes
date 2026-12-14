#!/usr/bin/env node

/**
 * `vfu` CLI (Commander.js): `votes-sync` writes the vote-first data;
 * `types` is a build step for the published type bundle.
 */

import { config } from 'dotenv';
import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { processTypes } from './types.js';
import { runVotesSyncCommand } from './votes-sync.js';

// Load environment variables from .env file
// Searches current directory and parent directories up to 3 levels
function loadEnvFile(): void {
  const envPaths = [
    path.join(process.cwd(), '.env'),
    path.join(process.cwd(), '..', '.env'),
    path.join(process.cwd(), '..', '..', '.env'),
    path.join(process.cwd(), '..', '..', '..', '.env'),
  ];
  
  for (const envPath of envPaths) {
    if (fs.existsSync(envPath)) {
      config({ path: envPath, quiet: true });
      return;
    }
  }
  
  // Try default (current directory)
  config({ quiet: true });
}

loadEnvFile();

const program = new Command();

program
  .name('vfu')
  .description('Vote-first congressional data from Congress.gov, senate.gov and congress-legislators');

// Types command
program
  .command('types')
  .description('Process TypeScript declaration files to remove module wrappers')
  .option('-i, --input <path>', 'Input .d.ts file path', './dist/index.d.ts')
  .option('-o, --output <path>', 'Output .d.ts file path', './dist/index.d.ts')
  .action(async (options) => {
    try {
      await processTypes(options);
      process.exit(0);
    } catch (error) {
      console.error('Error processing types file:', error);
      process.exit(1);
    }
  });

// Vote-first data
program
  .command('votes-sync')
  .description('Vote-first update: one file per vote, plus bills, amendments, nominations, treaties, rosters and legislators')
  .option('-o, --output <path>', 'Data directory (the site\'s src/data)', 'src/data')
  .option('--cache <path>', 'Cache directory for Congress.gov and senate.gov responses (optional between runs; the sync state is kept in the data directory)', '.cache')
  .option('-c, --congress <numbers>', 'Congress(es) to process, comma-separated (default: current, plus the previous for 90 days after a changeover)')
  .option('-l, --limit <number>', 'Small real run: at most this many new roll calls per chamber per Congress, and only the subjects they name; not recorded as the last run')
  .option('--summary <path>', 'Write a Markdown summary of the run (for the data PR body)')
  .option('--no-legislators', 'Skip legislator files')
  .option('--allow-failures', 'Write even when checks fail')
  .option('--nominations', 'Also sync nominations and treaties (their roll calls and voice/UC votes); off by default')
  .action(async (options) => {
    try {
      process.exit(await runVotesSyncCommand(options));
    } catch (error) {
      console.error('Error in votes-sync:', error);
      process.exit(1);
    }
  });

// Parse command line arguments
program.parse();

