import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runVotesSyncCommand, summaryMarkdown } from "./votes-sync.js";

describe("summaryMarkdown", () => {
  it("lists changes with links and the check summary", () => {
    const md = summaryMarkdown(
      { congresses: [119], added: ["119-s-2-251"], corrected: [], subjectsWritten: ["119-sjres-197"], legislatorsWritten: 0, checks: { errors: [], warnings: [] }, written: true, requests: 3 },
      (id) => (id === "119-s-2-251" ? "https://www.senate.gov/x.xml" : undefined),
    );
    assert.match(md, /Votes added: 1/);
    assert.match(md, /\[`119-s-2-251`\]\(https:\/\/www\.senate\.gov\/x\.xml\)/);
    assert.match(md, /Checks: 0 error/);
  });
});

describe("runVotesSyncCommand", () => {
  it("refuses to run without an API key or with bad numbers", async () => {
    const saved = process.env.CONGRESS_API_KEY;
    delete process.env.CONGRESS_API_KEY;
    assert.equal(await runVotesSyncCommand({}), 1);
    process.env.CONGRESS_API_KEY = "k";
    assert.equal(await runVotesSyncCommand({ congress: "abc" }), 1);
    assert.equal(await runVotesSyncCommand({ limit: "-1" }), 1);
    if (saved === undefined) delete process.env.CONGRESS_API_KEY;
    else process.env.CONGRESS_API_KEY = saved;
  });
});
