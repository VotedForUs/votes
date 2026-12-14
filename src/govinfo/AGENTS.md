# src/govinfo — GovInfo bulk data

| File | Role |
|------|------|
| `bill-status.ts` | Bill Status bulk data: `downloadBillStatus(congress, type)` downloads one bill type's zip and converts every file with `parseBillStatus` into the **Congress.gov API's own types** (`ExtendedBillSummary`, `BillAction[]`, `BillTitle[]`, `BillSummary[]`, `BillRelatedBill[]`, and each amendment's `AmendmentDetail` + actions). URL helpers `billStatusFileUrl`, `billStatusZipUrl`. |
| `govinfo-raw-files.types.ts` | The XML as `XmlUtils.parse(xml, { text: true, arrays: BILL_STATUS_ARRAYS })` returns it (all strings, lists always arrays) |

## What Bill Status is

GPO publishes one XML file per bill at `https://www.govinfo.gov/bulkdata/BILLSTATUS/{congress}/{type}/BILLSTATUS-{congress}{type}{number}.xml`, and one zip per type (`BILLSTATUS-{congress}-{type}.zip`). The Library of Congress generates them from the same records as the Congress.gov API, with the same element names. A file holds everything the API returns across a bill's detail, `/actions`, `/titles`, `/summaries`, `/relatedbills` and `/amendments` (each amendment with its full actions and `recordedVotes`), inline instead of behind `{ count, url }` links. User guide: https://github.com/usgpo/bill-status.

Measured (December 2026, 119th Congress): all 8 zips are ~55 MB, 20,648 bills, 7,355 amendments; downloading and converting them takes ~45 s. A file inside a zip is byte-identical to the same file at its own URL, so each record cites that URL and its SHA-256.

## Conversion rules

- Values are typed per field (`congress`, `rollNumber`, `sessionNumber`, `sourceSystem.code`, `titleTypeCode`, `district` are numbers; a bill or amendment `number` stays a string). Never let the parser guess: `versionCode` `00` must stay `00`.
- The API's own links are not in the XML and are rebuilt from ids exactly as the API writes them: `{ count, url }` list links, member, committee (chamber from the system code's first letter) and bill URLs.
- Keys come out in the API's JSON order and absent fields are left out, so a converted bill can be compared with an API response directly.
- `bill-status.test.ts` holds the converter to that: same-day API responses and Bill Status files for H.R. 5235, S.Res. 954, H.J.Res. 229, S. 1582 and SA 2307 must be equal apart from the source differences below.

## Source differences (bulk vs API)

- **Freshness.** GPO writes a file a median ~3 h (90th percentile ~11 h) after the record changes, and the zips are rebuilt about daily. A file can also stall: S. 2339's file stayed at its October record while the API showed six new December actions. **The API is the source of truth**: compare a bill's API `updateDate` with the bulk record's before trusting the bulk copy.
- `constitutionalAuthorityStatementText`: GovInfo's CDATA has no line breaks.
- An amendment's `latestAction.links` point to the Senate vote's `.xml` where the API points to its `.htm` page.
- `BillRelatedBill.number`: the API sends a number although the type says string; the converter keeps the type's string.
- Nominations and treaties have no bulk equivalent; they come from the API only.
