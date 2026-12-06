import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { EventEmitter } from "node:events";
import { createTempFs } from "../test-utils/temp-fs.js";
import fs from "node:fs";
import {
  getLegislators,
  reduceLegislator,
  buildLegislatorsFromCache,
  downloadLegislatorImage,
  legislatorJsonWithoutUpdateDates,
  legislatorImageNeedsDownload,
} from "./legislators.js";
import { wrapFsWithThrow } from "../utils/mocks/wrap-fs-with-throw.js";
import { MockLegislators, mockLegislatorsOutput } from "../legislators/mocks/mock-legislators.js";
import type { Legislator } from "../legislators/legislators.types.js";

const sandbox = createTempFs();
const R = sandbox.root;

/**
 * Creates a mock HTTP get function for testing downloadLegislatorImage.
 * The returned mock supports: success, HTTP error, redirect, and network error.
 */
function createMockHttpGet(behavior: {
  statusCode?: number;
  redirectTo?: string;
  networkError?: string;
} = {}) {
  return (_url: string, callback: (res: any) => void) => {
    const req = new EventEmitter();
    process.nextTick(() => {
      if (behavior.networkError) {
        req.emit('error', new Error(behavior.networkError));
        return;
      }
      const res = new EventEmitter() as any;
      res.statusCode = behavior.statusCode ?? 200;
      res.headers = behavior.redirectTo ? { location: behavior.redirectTo } : {};
      res.pipe = (fileStream: any) => {
        process.nextTick(() => fileStream.end());
      };
      callback(res);
    });
    return req;
  };
}

describe("CLI Legislators Module", () => {
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    sandbox.mount({});
    MockLegislators.reset();
  });

  afterEach(() => {
    sandbox.restore();
    MockLegislators.reset();
    process.chdir(originalCwd);
  });

  // Helper function to call getLegislators with default mock dependencies
  const callGetLegislators = async (
    outputDir?: string,
    small: boolean = false,
    fsModule: typeof fs = fs,
  ) => {
    return getLegislators(
      outputDir,
      small,
      undefined,
      fsModule,
      MockLegislators as any,
    );
  };

  // Helper to get written file content (per-file output: outputDir/bioguideid.json)
  const getWrittenContent = (outputDir: string, bioguideId: string = "A000001"): any => {
    const filePath = `${outputDir.replace(/\/$/, "")}/${bioguideId}.json`;
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    return content ? JSON.parse(content) : null;
  };

  describe("legislatorJsonWithoutUpdateDates", () => {
    test("removes updateDate and recurses", () => {
      const input = {
        bioguideId: "A000001",
        updateDate: "2025-01-01",
        nested: { updateDate: "x", keep: 1 },
      };
      const out = legislatorJsonWithoutUpdateDates(input) as Record<string, unknown>;
      assert.ok(!('updateDate' in out));
      const nested = out.nested as Record<string, unknown>;
      assert.ok(!('updateDate' in nested));
      assert.strictEqual(nested.keep, 1);
    });
  });

  describe("reduceLegislator", () => {
    test("should reduce representative with all required fields", () => {
      const legislator: Legislator = {
        bioguideId: "A000001",
        name: {
          official_full: "Alex Anderson",
          last: "Anderson",
        },
        latest_term: {
          type: "rep",
          state: "CA",
          district: 1,
          party: "Democrat",
        },
        depiction: {
          imageUrl: "https://example.com/image.jpg",
          attribution: "Photo credit",
        },
        lis_member_id: "LIS123",
      } as Legislator;

      const reduced = reduceLegislator(legislator);

      assert.strictEqual(reduced.id, "A000001");
      assert.strictEqual(reduced.bioguide, "A000001");
      assert.strictEqual(reduced.name, "Alex Anderson");
      assert.strictEqual(reduced.lastName, "Anderson");
      assert.strictEqual(reduced.state, "CA");
      assert.strictEqual(reduced.party, "Democrat");
      assert.strictEqual(reduced.district, 1);
      assert.strictEqual(reduced.nameTitle, "Rep. Alex Anderson (CA-1)");
      assert.strictEqual(reduced.imageUrl, "https://example.com/image.jpg");
      assert.strictEqual(reduced.attribution, "Photo credit");
      assert.strictEqual(reduced.type, "rep");
      assert.strictEqual(reduced.lis_member_id, "LIS123");
      assert.strictEqual(reduced.stateRank, undefined);
    });

    test("should reduce senator with state rank", () => {
      const legislator: Legislator = {
        bioguideId: "S000001",
        name: {
          official_full: "Sarah Smith",
          last: "Smith",
        },
        latest_term: {
          type: "sen",
          state: "NY",
          party: "Republican",
          state_rank: "senior",
        },
        lis_member_id: "LIS456",
      } as Legislator;

      const reduced = reduceLegislator(legislator);

      assert.strictEqual(reduced.id, "S000001");
      assert.strictEqual(reduced.nameTitle, "Sen. Sarah Smith (NY)");
      assert.strictEqual(reduced.type, "sen");
      assert.strictEqual(reduced.stateRank, "senior");
      assert.strictEqual(reduced.district, undefined);
    });

    test("should handle legislator with missing optional fields", () => {
      const legislator: Legislator = {
        bioguideId: "M000001",
        name: {
          official_full: "Mike Miller",
          last: "Miller",
        },
        latest_term: {
          type: "rep",
          state: "TX",
          district: 5,
          party: "Independent",
        },
      } as Legislator;

      const reduced = reduceLegislator(legislator);

      assert.strictEqual(reduced.id, "M000001");
      assert.strictEqual(reduced.imageUrl, undefined);
      assert.strictEqual(reduced.attribution, undefined);
      assert.strictEqual(reduced.lis_member_id, undefined);
    });
  });

  describe("getLegislators", () => {
    test("should generate legislators with default path", async () => {
      const defaultDir = `${process.cwd()}/.cache/legislators`;
      await callGetLegislators();
      assert.ok(fs.existsSync(`${defaultDir}/A000001.json`), "File should be written to default dir");
      const leg = getWrittenContent(defaultDir);
      assert.ok(leg, "Should have one legislator file");
      assert.strictEqual(leg.bioguideId ?? leg.bioguide, "A000001");
    });

    test("should generate legislators with custom path", async () => {
      const customDir = `${R}/custom/path/legislators`;
      await callGetLegislators(customDir);
      assert.ok(fs.existsSync(`${customDir}/A000001.json`), "File should be written to custom dir");
      const leg = getWrittenContent(customDir);
      assert.ok(leg);
    });

    test("should create output directory if it doesn't exist", async () => {
      const outputDir = `${R}/deep/nested/path`;
      await callGetLegislators(outputDir);
      assert.ok(fs.existsSync(`${outputDir}/A000001.json`), "File should be written");
      assert.ok(fs.existsSync(`${R}/deep/nested/path`), "Directory should be created");
    });

    test("should write valid JSON to file", async () => {
      const outputDir = `${R}/test`;
      await callGetLegislators(outputDir);
      const leg = getWrittenContent(outputDir);
      assert.ok(leg, "Should be valid JSON object");
    });

    test("should write legislators data received from Legislators class", async () => {
      const outputDir = `${R}/test`;
      await callGetLegislators(outputDir);
      const leg = getWrittenContent(outputDir);
      assert.strictEqual(leg.bioguideId, "A000001");
      assert.strictEqual(leg.id?.twitter, "alexanderson");
      assert.strictEqual(leg.id?.facebook, "alexanderson");
    });

    test("should reduce legislators when small flag is true", async () => {
      const outputDir = `${R}/test`;
      await callGetLegislators(outputDir, true);
      const leg = getWrittenContent(outputDir);
      assert.strictEqual(leg.id, "A000001");
      assert.strictEqual(leg.bioguide, "A000001");
      assert.ok(leg.nameTitle);
      assert.strictEqual(leg.terms, undefined);
    });

    test("should handle error when file write fails", async () => {
      const wrappedFs = wrapFsWithThrow(fs);
      wrappedFs.setShouldThrowError(true, "Permission denied");
      await assert.rejects(
        () => callGetLegislators(`${R}/readonly`, false, wrappedFs),
        { message: /Permission denied/ },
        "Should throw error when file write fails"
      );
    });

    test("should handle error when Legislators.getAllLegislators fails", async () => {
      MockLegislators.setShouldThrowError(true, "Failed to fetch legislators");
      await assert.rejects(
        () => callGetLegislators(`${R}/test`),
        { message: /Failed to fetch legislators/ },
        "Should throw error when getAllLegislators fails"
      );
    });

    test("should pass congress option", async () => {
      const outputDir = `${R}/test`;
      await getLegislators(
        outputDir,
        false,
        { congress: 118 },
        fs,
        MockLegislators as any,
      );
      assert.ok(fs.existsSync(`${outputDir}/A000001.json`), "File should be written");
    });

    test("should skip image download when legislator has no imageUrl", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: undefined },
      ] as any);
      const mockGet = createMockHttpGet({ statusCode: 200 });
      await getLegislators(outputDir, false, { imagesDir }, fs, MockLegislators as any, mockGet, mockGet);
      assert.ok(fs.existsSync(`${outputDir}/A000001.json`));
      assert.ok(!fs.existsSync(`${imagesDir}/A000001.jpg`), "No image should be downloaded");
    });

    test("should create imagesDir if it does not exist", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images/legislators`;
      const mockGet = createMockHttpGet({ statusCode: 200 });
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(outputDir, false, { imagesDir }, fs, MockLegislators as any, mockGet, mockGet);
      assert.ok(fs.existsSync(imagesDir), "imagesDir should be created");
    });

    test("should update imageUrl to local path when image file is already cached on disk", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      sandbox.mount({
        [`${R}/images/A000001.jpg`]: "image data",
      });
      const mockGet = createMockHttpGet({ statusCode: 404 });
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(outputDir, false, { imagesDir }, fs, MockLegislators as any, mockGet, mockGet);
      const written = JSON.parse(fs.readFileSync(`${outputDir}/A000001.json`, "utf-8"));
      assert.strictEqual(written.depiction.imageUrl, "/images/legislators/A000001.jpg", "imageUrl should point to local path when file already exists");
    });

    test("skips image download when member updateDate matches last image fetch", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      const congressCacheDir = `${R}/cache/congress`;
      sandbox.mount({
        [`${R}/images/A000001.jpg`]: "cached-bytes",
        [`${congressCacheDir}/memberUpdateDates-119.json`]: JSON.stringify({ A000001: "2024-01-01" }),
        [`${congressCacheDir}/memberImageDates-119.json`]: JSON.stringify({ A000001: "2024-01-01" }),
      });
      let getCalls = 0;
      const mockGet = (url: string, callback: (res: any) => void) => {
        getCalls++;
        return createMockHttpGet({ statusCode: 404 })(url, callback);
      };
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(
        outputDir,
        false,
        { imagesDir, congressCacheDir },
        fs,
        MockLegislators as any,
        mockGet as any,
        mockGet as any,
      );
      assert.strictEqual(getCalls, 0, "should not GET when dates match and file exists");
      assert.strictEqual(fs.readFileSync(`${imagesDir}/A000001.jpg`, "utf-8"), "cached-bytes");
      const written = JSON.parse(fs.readFileSync(`${outputDir}/A000001.json`, "utf-8"));
      assert.strictEqual(written.depiction.imageUrl, "/images/legislators/A000001.jpg");
    });

    test("re-downloads image when member updateDate differs from last image fetch", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      const congressCacheDir = `${R}/cache/congress`;
      sandbox.mount({
        [`${R}/images/A000001.jpg`]: "stale-bytes",
        [`${congressCacheDir}/memberUpdateDates-119.json`]: JSON.stringify({ A000001: "2025-06-01" }),
        [`${congressCacheDir}/memberImageDates-119.json`]: JSON.stringify({ A000001: "2024-01-01" }),
      });
      const mockGet = createMockHttpGet({ statusCode: 200 });
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(
        outputDir,
        false,
        { imagesDir, congressCacheDir },
        fs,
        MockLegislators as any,
        mockGet,
        mockGet,
      );
      assert.notStrictEqual(fs.readFileSync(`${imagesDir}/A000001.jpg`, "utf-8"), "stale-bytes");
      const imageDates = JSON.parse(fs.readFileSync(`${congressCacheDir}/memberImageDates-119.json`, "utf-8"));
      assert.strictEqual(imageDates.A000001, "2025-06-01");
      const written = JSON.parse(fs.readFileSync(`${outputDir}/A000001.json`, "utf-8"));
      assert.strictEqual(written.depiction.imageUrl, "/images/legislators/A000001.jpg");
    });

    test("downloads image when file is missing even if dates are unset", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      const mockGet = createMockHttpGet({ statusCode: 200 });
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(outputDir, false, { imagesDir }, fs, MockLegislators as any, mockGet, mockGet);
      assert.ok(fs.existsSync(`${imagesDir}/A000001.jpg`));
      const written = JSON.parse(fs.readFileSync(`${outputDir}/A000001.json`, "utf-8"));
      assert.strictEqual(written.depiction.imageUrl, "/images/legislators/A000001.jpg");
    });

    test("should update imageUrl to local path after download", async () => {
      const outputDir = `${R}/test`;
      const imagesDir = `${R}/images`;
      const mockGet = createMockHttpGet({ statusCode: 200 });
      MockLegislators.setMockLegislators([
        { ...mockLegislatorsOutput[0], depiction: { imageUrl: "https://example.com/A000001.jpg" } },
      ] as any);
      await getLegislators(outputDir, false, { imagesDir }, fs, MockLegislators as any, mockGet, mockGet);
      const written = JSON.parse(fs.readFileSync(`${outputDir}/A000001.json`, "utf-8"));
      assert.strictEqual(written.depiction.imageUrl, "/images/legislators/A000001.jpg");
    });
  });

  describe("buildLegislatorsFromCache", () => {
    test("should return 0 when cache file does not exist", () => {
      const count = buildLegislatorsFromCache({
        cachePath: `${R}/nonexistent/all-legislators.json`,
        outputDir: `${R}/test`,
        fsModule: fs,
      });
      assert.strictEqual(count, 0);
    });

    test("should return 0 for invalid JSON in cache file", () => {
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: "not valid json{{{" });
      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/test`,
        fsModule: fs,
      });
      assert.strictEqual(count, 0);
    });

    test("should return 0 when cache file is not an array", () => {
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: JSON.stringify({ notAnArray: true }) });
      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/test`,
        fsModule: fs,
      });
      assert.strictEqual(count, 0);
    });

    test("should write full legislator files from cache", () => {
      const data: Legislator[] = mockLegislatorsOutput;
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: JSON.stringify(data) });

      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/output`,
        fsModule: fs,
      });

      assert.strictEqual(count, 1);
      assert.ok(fs.existsSync(`${R}/output/A000001.json`));
      const written = JSON.parse(fs.readFileSync(`${R}/output/A000001.json`, "utf-8"));
      assert.strictEqual(written.bioguideId, "A000001");
    });

    test("should write reduced (small) legislator files from cache", () => {
      const data: Legislator[] = mockLegislatorsOutput;
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: JSON.stringify(data) });

      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/output`,
        small: true,
        fsModule: fs,
      });

      assert.strictEqual(count, 1);
      const written = JSON.parse(fs.readFileSync(`${R}/output/A000001.json`, "utf-8"));
      assert.strictEqual(written.id, "A000001");
      assert.strictEqual(written.bioguide, "A000001");
      assert.strictEqual(written.terms, undefined);
    });

    test("should create output directory if it does not exist", () => {
      const data: Legislator[] = mockLegislatorsOutput;
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: JSON.stringify(data) });

      buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/deep/nested/output`,
        fsModule: fs,
      });

      assert.ok(fs.existsSync(`${R}/deep/nested/output`));
    });

    test("should skip entries without a bioguide ID", () => {
      const data = [{ bioguideId: undefined, name: { official_full: "No ID" } }];
      sandbox.mount({ [`${R}/cache/all-legislators.json`]: JSON.stringify(data) });

      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/output`,
        fsModule: fs,
      });

      assert.strictEqual(count, 0);
    });

    test("skips write when only updateDate differs", () => {
      const baseLeg = { ...mockLegislatorsOutput[0], updateDate: "2025-01-01" };
      sandbox.mount({
        [`${R}/cache/all-legislators.json`]: JSON.stringify([{ ...baseLeg, updateDate: "2099-12-31" }]),
        [`${R}/output/A000001.json`]: JSON.stringify(baseLeg, null, 2),
      });
      const mtimeBefore = fs.statSync(`${R}/output/A000001.json`).mtimeMs;
      const count = buildLegislatorsFromCache({
        cachePath: `${R}/cache/all-legislators.json`,
        outputDir: `${R}/output`,
        fsModule: fs,
      });
      assert.strictEqual(count, 1);
      const mtimeAfter = fs.statSync(`${R}/output/A000001.json`).mtimeMs;
      assert.strictEqual(mtimeBefore, mtimeAfter);
    });
  });
});

describe("legislatorImageNeedsDownload", () => {
  test("downloads when dest is missing", () => {
    assert.strictEqual(legislatorImageNeedsDownload(false, "2024-01-01", "2024-01-01"), true);
    assert.strictEqual(legislatorImageNeedsDownload(false, undefined, undefined), true);
  });

  test("skips when dest exists and dates match", () => {
    assert.strictEqual(legislatorImageNeedsDownload(true, "2024-01-01", "2024-01-01"), false);
    assert.strictEqual(legislatorImageNeedsDownload(true, undefined, undefined), false);
  });

  test("downloads when dest exists and dates differ", () => {
    assert.strictEqual(legislatorImageNeedsDownload(true, "2025-06-01", "2024-01-01"), true);
    assert.strictEqual(legislatorImageNeedsDownload(true, "2025-06-01", undefined), true);
  });
});

describe("downloadLegislatorImage", () => {
  afterEach(() => {
    sandbox.restore();
    MockLegislators.reset();
  });

  test("returns local path when file already exists", async () => {
    sandbox.mount({ [`${R}/images/A000001.jpg`]: "image data" });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
  });

  test("re-downloads when forceRefresh is true and file exists", async () => {
    sandbox.mount({ [`${R}/images/A000001.jpg`]: "stale" });
    let getCalls = 0;
    const mockGet = (url: string, callback: (res: any) => void) => {
      getCalls++;
      return createMockHttpGet({ statusCode: 200 })(url, callback);
    };
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet as any,
      mockGet as any,
      true,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
    assert.strictEqual(getCalls, 1);
    assert.notStrictEqual(fs.readFileSync(`${R}/images/A000001.jpg`, "utf-8"), "stale");
  });

  test("keeps local path when forceRefresh download fails and dest exists", async () => {
    sandbox.mount({ [`${R}/images/A000001.jpg`]: "stale" });
    const mockGet = createMockHttpGet({ statusCode: 404 });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
      mockGet,
      true,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
    assert.strictEqual(fs.readFileSync(`${R}/images/A000001.jpg`, "utf-8"), "stale");
  });

  test("returns local path after successful HTTPS download", async () => {
    sandbox.mount({ [`${R}/images`]: {} });
    const mockGet = createMockHttpGet({ statusCode: 200 });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
  });

  test("returns original URL on HTTP error status", async () => {
    sandbox.mount({});
    const mockGet = createMockHttpGet({ statusCode: 404 });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "https://example.com/A000001.jpg");
  });

  test("returns original URL on missing status code", async () => {
    sandbox.mount({});
    const mockGet = createMockHttpGet({ statusCode: undefined });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "https://example.com/A000001.jpg");
  });

  test("follows redirect with location header", async () => {
    sandbox.mount({ [`${R}/images`]: {} });
    const redirectTarget = "https://example.com/redirected/A000001.jpg";
    let callCount = 0;
    const mockGet = (url: string, callback: (res: any) => void) => {
      const req = new EventEmitter();
      process.nextTick(() => {
        const res = new EventEmitter() as any;
        if (callCount === 0) {
          res.statusCode = 301;
          res.headers = { location: redirectTarget };
          res.pipe = () => {};
        } else {
          res.statusCode = 200;
          res.headers = {};
          res.pipe = (fileStream: any) => {
            process.nextTick(() => fileStream.end());
          };
        }
        callCount++;
        callback(res);
      });
      return req;
    };
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet as any,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
  });

  test("returns original URL on redirect without location", async () => {
    sandbox.mount({});
    const mockGet = createMockHttpGet({ statusCode: 301 });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "https://example.com/A000001.jpg");
  });

  test("returns original URL on network error", async () => {
    sandbox.mount({});
    const mockGet = createMockHttpGet({ networkError: "ECONNREFUSED" });
    const result = await downloadLegislatorImage(
      "https://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "https://example.com/A000001.jpg");
  });

  test("uses http module for http:// URLs", async () => {
    sandbox.mount({ [`${R}/images`]: {} });
    const mockHttpsGet = createMockHttpGet({ statusCode: 404 });
    const mockHttpGet = createMockHttpGet({ statusCode: 200 });
    const result = await downloadLegislatorImage(
      "http://example.com/A000001.jpg",
      "A000001",
      `${R}/images`,
      fs,
      mockHttpsGet,
      mockHttpGet,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
  });

  test("uses image extension from URL pathname", async () => {
    sandbox.mount({ [`${R}/images`]: {} });
    const mockGet = createMockHttpGet({ statusCode: 200 });
    const result = await downloadLegislatorImage(
      "https://example.com/photos/A000001.png",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "/images/legislators/A000001.png");
  });

  test("defaults to .jpg when URL has no extension", async () => {
    sandbox.mount({ [`${R}/images`]: {} });
    const mockGet = createMockHttpGet({ statusCode: 200 });
    const result = await downloadLegislatorImage(
      "https://example.com/photos/A000001",
      "A000001",
      `${R}/images`,
      fs,
      mockGet,
    );
    assert.strictEqual(result, "/images/legislators/A000001.jpg");
  });
});

