# src/utils — fetching, caching, parsing

| File | Role |
|------|------|
| `fetchUtils.ts` | `makeCachedApiCall` (Congress.gov), `makeHttpRequest` (status → typed `FetchError`), `getCacheFilePath`, `readCacheFile`, `clearApiCache` |
| `cache-config.ts` | `CacheConfig`: root `.cache/` dir and named subdirectories |
| `xml-utils.ts` | `XmlUtils.downloadXml`: download + cache raw XML, parse with fast-xml-parser |
| `yaml-utils.ts` | `YamlUtils.downloadYaml[Multiple]`: download, parse with js-yaml, cache the parsed result |
| `mocks/` | `MockXmlUtils`, `MockYamlUtils`, fs helpers for tests |

## Cache semantics (shared by all three)

- Entries are permanent by default. YAML/XML downloads accept `maxAgeMs`: an older cached file is re-downloaded, and if that download fails the stale copy is returned with a warning. `skipCache` → neither read nor write; `forceRefresh` (API only) → skip read, still write.
- Congress.gov responses live at `.cache/congress/<endpoint path>[_<sorted params>].json`. See `getCacheFilePath`; params with `undefined` values are part of the key.
- YAML and XML files live where the caller says (legislator sources use `CacheConfig.getLegislatorsCacheDir()` → `.cache/legislators/`).
- `CacheConfig.getRootCacheDir()` resolves to `process.cwd()/.cache`. Its workspace-root search uses `require()` inside ESM and never succeeds; do not rely on it.

## Parsing

- `XmlUtils.parse(xml)` exposes the same parser for fixtures, so tests parse real-format XML exactly as production does.
- XML parser options: `ignoreAttributes: false`, `attributeNamePrefix: "@_"`, `textNodeName: "#text"`, `parseAttributeValue: true`, `trimValues: true`. So `<senator lis_member_id="S428">` parses to `{ "@_lis_member_id": "S428", … }` and an element with attributes and text to `{ "#text": "...", "@_code": "..." }`. Numeric-looking text becomes a number.
- A single child element parses to an object, several to an array. Normalise with `Array.isArray` before iterating.
- js-yaml 5 ships its own types; `yaml.load` returns `unknown`.

## Errors

- `makeHttpRequest` maps 401/403/404/429/5xx to `FetchError` with `status`. Nothing retries; a 429 or 503 surfaces to the caller, and most `CongressApi` callers log and continue with partial data.
- XML/YAML downloads throw on non-2xx.
- The XML downloader sends browser-like headers because senate.gov rejects bare clients.

## Tests

`fetchUtils.test.ts`, `xml-utils.test.ts` and `yaml-utils.test.ts` use `fetch-mock` for HTTP and `createTempFs()` (`src/test-utils/temp-fs.ts`) for the cache directory. Fixtures that stand in for a remote file should be trimmed copies of the real file.
