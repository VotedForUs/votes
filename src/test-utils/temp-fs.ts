/**
 * Real-filesystem replacement for `mock-fs` in tests.
 *
 * `mock-fs` patches Node's internal fs bindings and stopped working on Node 26.
 * This helper keeps the same tree shape (`{ "/path/file.json": "contents",
 * "/dir": {} }`) but writes it into a fresh temporary directory, so tests run
 * against the real `fs` module on every supported Node version.
 *
 * Each test file creates one sandbox at module load. Absolute paths in a test
 * are written as `sandbox.root + "/path"` (or `sb("/path")`), which keeps them
 * valid both inside a mounted tree and when passed to the code under test.
 *
 * @example
 * const sandbox = createTempFs();
 * const R = sandbox.root;
 * beforeEach(() => sandbox.mount({ [`${R}/cache/a.json`]: "{}" }));
 * afterEach(() => sandbox.restore());
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** A directory tree: a string or Buffer is a file, a nested object is a directory. */
export interface TempFsTree {
  [entry: string]: string | Buffer | Uint8Array | TempFsTree;
}

/** Handle returned by {@link createTempFs}. */
export interface TempFs {
  /** Absolute path of the sandbox root. Stable for the life of the test file. */
  readonly root: string;
  /**
   * Empties the sandbox, writes `tree` into it and makes it the working
   * directory, so relative paths (for example `.cache/`) also land inside it.
   * Keys may be absolute paths under {@link TempFs.root} or paths relative to it.
   */
  mount(tree?: TempFsTree): void;
  /** Empties the sandbox and restores the original working directory. */
  restore(): void;
  /** Joins a path onto the sandbox root (`sb("/cache")` → `<root>/cache`). */
  path(...segments: string[]): string;
}

/**
 * Writes a {@link TempFsTree} below `base`.
 *
 * @param base Directory the tree's relative keys resolve against
 * @param tree Files and directories to create
 */
function writeTree(base: string, tree: TempFsTree): void {
  for (const [key, value] of Object.entries(tree)) {
    const target = path.isAbsolute(key) ? key : path.join(base, key);
    if (typeof value === "string" || value instanceof Uint8Array) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, value);
    } else {
      fs.mkdirSync(target, { recursive: true });
      writeTree(target, value);
    }
  }
}

/**
 * Removes everything inside `dir` but keeps `dir` itself.
 *
 * @param dir Directory to empty
 */
function emptyDir(dir: string): void {
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

/**
 * Creates a sandbox directory under the OS temp dir. It is deleted when the
 * process exits.
 *
 * @param prefix Name prefix for the temp directory
 * @returns The sandbox handle
 */
export function createTempFs(prefix = "votes-test-"): TempFs {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const originalCwd = process.cwd();
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

  return {
    root,
    mount(tree: TempFsTree = {}): void {
      emptyDir(root);
      writeTree(root, tree);
      process.chdir(root);
    },
    restore(): void {
      process.chdir(originalCwd);
      emptyDir(root);
    },
    path(...segments: string[]): string {
      return path.join(root, ...segments);
    },
  };
}
