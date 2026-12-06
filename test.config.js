/**
 * Test entry point: discovers every `*.test.ts` under `src/` and `scripts/`
 * and runs them with Node's built-in test runner via @scottnath/devx.
 *
 *   node --import tsx test.config.js [--coverage]
 */
import { runNodeTests } from '@scottnath/devx/test-runner';

runNodeTests({
  testDir: ['src', 'scripts'],
  coverageExcludeGlobs: ['**/*.test.ts', '**/mocks/**', '**/node_modules/**', 'src/test-setup.ts'],
});
