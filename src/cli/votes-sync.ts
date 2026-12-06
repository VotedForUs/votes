/**
 * `vfu votes-sync` command: option parsing and the run summary.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { votesSync, type VotesSyncReport } from "../sync/sync.js";
import { formatChecks } from "../checks/checks.js";

/** Parsed command-line options. */
export interface VotesSyncCliOptions {
  output?: string;
  cache?: string;
  congress?: string;
  limit?: string;
  summary?: string;
  legislators?: boolean;
  allowFailures?: boolean;
}

/**
 * Markdown summary of a run, for the data PR body. It lists what changed and
 * links each vote to its official source; it never characterises a vote.
 *
 * @param report Run report
 * @param sourceOf Vote id → first source URL
 * @returns Markdown
 */
export function summaryMarkdown(report: VotesSyncReport, sourceOf: (id: string) => string | undefined = () => undefined): string {
  const list = (ids: string[]) => ids.slice(0, 200).map((id) => {
    const url = sourceOf(id);
    return url ? `- [\`${id}\`](${url})` : `- \`${id}\``;
  }).concat(ids.length > 200 ? [`- … ${ids.length - 200} more`] : []);
  return [
    `## Vote data update (${report.congresses.join(", ")})`,
    "",
    `- Votes added: ${report.added.length}`,
    `- Votes corrected at the source: ${report.corrected.length}`,
    `- Subjects rebuilt: ${report.subjectsWritten.length}`,
    `- Legislator files changed: ${report.legislatorsWritten}`,
    `- Requests: ${report.requests}`,
    "",
    ...(report.corrected.length ? ["### Corrected", ...list(report.corrected), ""] : []),
    ...(report.added.length ? ["### Added", ...list(report.added), ""] : []),
    "### Checks",
    "```",
    formatChecks(report.checks),
    "```",
  ].join("\n");
}

/**
 * Runs `votes-sync` from parsed options.
 *
 * @param options CLI options
 * @returns Process exit code (1 when checks failed or the run errored)
 */
export async function runVotesSyncCommand(options: VotesSyncCliOptions): Promise<number> {
  const congressApiKey = process.env.CONGRESS_API_KEY;
  if (!congressApiKey) {
    console.error("CONGRESS_API_KEY is not set");
    return 1;
  }
  const congresses = options.congress ? options.congress.split(",").map((c) => Number(c.trim())) : undefined;
  if (congresses?.some((c) => !Number.isInteger(c) || c < 1)) {
    console.error("--congress must be a number or comma-separated numbers");
    return 1;
  }
  const limit = options.limit !== undefined ? Number(options.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    console.error("--limit must be a whole number");
    return 1;
  }
  const outDir = path.resolve(options.output ?? path.join("src", "data"));
  const cacheDir = path.resolve(options.cache ?? path.join(".cache", "votes-v3"));
  const report = await votesSync({
    outDir,
    cacheDir,
    congressApiKey,
    congresses,
    limit,
    skipLegislators: options.legislators === false,
    allowFailures: options.allowFailures,
    log: (m) => console.log(m),
  });
  if (options.summary) {
    const sourceOf = (id: string): string | undefined => {
      const file = path.join(outDir, id.split("-")[0], "votes", `${id}.json`);
      if (!fs.existsSync(file)) return undefined;
      const sources = (JSON.parse(fs.readFileSync(file, "utf8")) as { sources?: Array<{ url: string }> }).sources;
      return sources?.[0]?.url;
    };
    fs.mkdirSync(path.dirname(path.resolve(options.summary)), { recursive: true });
    fs.writeFileSync(options.summary, summaryMarkdown(report, sourceOf));
  }
  if (!report.written) {
    console.error("Checks failed; nothing was written.");
    return 1;
  }
  return 0;
}
