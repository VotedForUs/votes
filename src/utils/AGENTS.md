# src/utils — fetching, caching, parsing

| File | Role |
|------|------|
| `fetchUtils.ts` | `makeCachedApiCall` (Congress.gov), `makeHttpRequest` / `makeHttpTextRequest` (status → typed `FetchError`), `getCacheFilePath`, `downloadFile` (portraits) |
| `cache-config.ts` | `CacheConfig`: root `.cache/` dir and named subdirectories |
| `xml-utils.ts` | `XmlUtils.downloadXml`: download + cache raw XML, parse with fast-xml-parser |
| `yaml-utils.ts` | `YamlUtils.downloadYaml[Multiple]`: download, parse with js-yaml, cache the parsed result |
| `zip-utils.ts` | `ZipUtils.downloadText`: download a zip (no cache) and decode its files as UTF-8 exactly, with the archive's `SourceRef`; `readText` for bytes in hand |
| `source-ref.ts` | Provenance (`sourceRefFor`, `publicUrl`, sidecar files) and retries (`withRetry`, `isRetryableStatus`) shared by all three downloaders |
| `mocks/` | `MockXmlUtils`, `MockYamlUtils` (accept raw file text and parse it as production does; `setMissingAs404`), fs helpers for tests |

## Cache semantics (shared by all three)

- Entries are permanent by default. YAML/XML downloads accept `maxAgeMs`: an older cached file is re-downloaded, and if that download fails the stale copy is returned with a warning. `skipCache` → neither read nor write; `forceRefresh` (API only) → skip read, still write.
- Congress.gov responses live at `.cache/congress/<endpoint path>[_<sorted params>].json`. See `getCacheFilePath`; params with `undefined` values are part of the key.
- YAML and XML files live where the caller says (legislator sources use `CacheConfig.getLegislatorsCacheDir()` → `.cache/legislators/`).
- `CacheConfig.getRootCacheDir()` resolves to `process.cwd()/.cache`. Its workspace-root search uses `require()` inside ESM and never succeeds; do not rely on it.

## Parsing

- `XmlUtils.parse(xml)` exposes the same parser for fixtures, so tests parse real-format XML exactly as production does.
- `XmlUtils.parse(xml, { text: true, arrays })` keeps every value a string and always returns the named elements as arrays. Use it when the caller types each field itself (GovInfo Bill Status), so `00` stays `00`.
- XML parser options: `ignoreAttributes: false`, `attributeNamePrefix: "@_"`, `textNodeName: "#text"`, `parseAttributeValue: true`, `trimValues: true`. So `<senator lis_member_id="S428">` parses to `{ "@_lis_member_id": "S428", … }` and an element with attributes and text to `{ "#text": "...", "@_code": "..." }`. Numeric-looking text becomes a number.
- A single child element parses to an object, several to an array. Normalise with `XmlUtils.toArray` before iterating (this bit v2: a one-member roll would not iterate).
- js-yaml 5 ships its own types; `yaml.load` returns `unknown`.

## Provenance

`sha256` and `sourceRefFor` accept text or raw bytes (a zip is hashed as bytes).

Each cached document has a sidecar `{cacheFile}.source` holding its `SourceRef`: the URL without `api_key`, when it was retrieved, and the SHA-256 of the body **as received**. Caches re-serialise JSON and YAML, so the hash is taken before that.
- `makeCachedApiCall` reports it through `config.onSource`. When `onSource` is set, a cached copy with no sidecar is re-fetched.
- `XmlUtils.downloadXml` returns `source`. The XML cache is the raw body, so an old copy is hashed from disk.
- `YamlUtils.downloadYaml` returns `source`. A cached copy with no sidecar is re-downloaded.

## Errors and retries

- `makeHttpRequest` maps 401/403/404/429/5xx to `FetchError` with `status` and does not retry.
- `makeCachedApiCall` retries 403/429/5xx when `config.retry` is set (`AbstractCongressApi` sets 4 attempts). It waits a minute per attempt for 429, otherwise 1 s, 4 s, 16 s. It also accepts `maxAgeMs` and `beforeRequest` (rate limiting).
- XML downloads take `retry` (senate.gov's bot protection answers 403 for a few seconds under load) and `accept`. A body that fails `accept` (senate.gov's HTML "not available" page for an unpublished vote) throws `XmlUnavailableError` and is not cached.
- XML/YAML downloads throw on non-2xx (with `status` on XML errors).
- The XML downloader sends browser-like headers because senate.gov rejects bare clients.

## Tests

`fetchUtils.test.ts`, `xml-utils.test.ts` and `yaml-utils.test.ts` use `fetch-mock` for HTTP and `createTempFs()` (`src/test-utils/temp-fs.ts`) for the cache directory. Fixtures that stand in for a remote file should be trimmed copies of the real file.
