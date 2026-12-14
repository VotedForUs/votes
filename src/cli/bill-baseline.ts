/**
 * The bulk baseline for `votes-sync`: GovInfo's Bill Status files for every
 * bill of a Congress, reconciled against Congress.gov's bill list.
 *
 * Congress.gov is the source of truth; the bulk files trail it (GPO writes a
 * file a median ~3 h after the record changes, and a file can stall for
 * weeks). So a bill comes from its bulk file only when Congress.gov's list
 * shows nothing newer; otherwise from the API, as before. Amendments come
 * from their bill's bulk file when that file is current and the amendment
 * has been quiet for a while.
 */
import type { SourceRef } from "../api-congress-gov/abstract-api.types.js";
import type { BillAction, AmendmentDetail } from "../api-congress-gov/abstract-api.types.js";
import { amendmentId, billId } from "../congress/ids.js";
import { billStatusTypes, downloadBillStatus, type BillStatusRecord } from "../govinfo/bill-status.js";

/** Why a listed bill is fetched from the API instead of its bulk file. */
export type ApiReason = "missing" | "behind" | "recent";

/** Which source each listed bill comes from. */
export interface BillSourceChoice {
  /** Bill ids taken from their bulk file */
  fromBulk: Set<string>;
  /** Bill ids fetched from the API, with the reason */
  fromApi: Map<string, ApiReason>;
}

/**
 * Chooses, per listed bill, between its bulk file and the API.
 *
 * Congress.gov's list gives a date only (`YYYY-MM-DD`), the bulk record a
 * timestamp. A bill goes to the API when it has no bulk file (`missing`),
 * when the list's date is later than the bulk record's (`behind`), or when
 * both fall on the same recent day (`recent`): the record may have changed
 * again after GPO wrote the file. Same-day records older than that are
 * taken as current.
 *
 * @param listed Bills from Congress.gov's list, with their `updateDate`
 * @param bulkUpdated Bill id → the bulk record's `updateDate`
 * @param today YYYY-MM-DD
 * @param recentDays How many days back a same-day match still goes to the API (default 2)
 * @returns The choice
 */
export function chooseBillSources(listed: Array<{ id: string; updateDate?: string }>, bulkUpdated: Map<string, string | undefined>, today: string, recentDays = 2): BillSourceChoice {
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - recentDays);
  const recentFrom = from.toISOString().slice(0, 10);
  const choice: BillSourceChoice = { fromBulk: new Set(), fromApi: new Map() };
  for (const { id, updateDate } of listed) {
    const bulk = bulkUpdated.get(id)?.slice(0, 10);
    const api = updateDate?.slice(0, 10);
    if (!bulk) choice.fromApi.set(id, "missing");
    else if (!api || api > bulk) choice.fromApi.set(id, "behind");
    else if (api === bulk && api >= recentFrom) choice.fromApi.set(id, "recent");
    else choice.fromBulk.add(id);
  }
  return choice;
}

/** An amendment taken from its bill's bulk file. */
export interface BaselineAmendment {
  detail: AmendmentDetail;
  actions: BillAction[];
  source: SourceRef;
}

/** The baseline for one Congress. */
export interface BillBaseline {
  /** Bill id → bulk record, for the bills chosen from bulk */
  bills: Map<string, BillStatusRecord>;
  /** Amendment id → amendment, for amendments of those bills quiet since `quietSince` */
  amendments: Map<string, BaselineAmendment>;
  /** The choice made for every listed bill */
  choice: BillSourceChoice;
}

/** Options for {@link loadBillBaseline}. */
export interface BillBaselineOptions {
  /** YYYY-MM-DD */
  today: string;
  /** Amendments whose latest action is on or after this day come from the API */
  quietSince: string;
  /** See {@link chooseBillSources} */
  recentDays?: number;
  /** Downloads one bill type (tests); default {@link downloadBillStatus} */
  download?: (congress: number, type: string) => Promise<Map<string, BillStatusRecord>>;
  log?: (message: string) => void;
}

/**
 * Downloads the Bill Status files of a Congress and decides, per listed bill,
 * whether to use them.
 *
 * @param congress Congress number
 * @param listed Bills from Congress.gov's list, with their `updateDate`
 * @param options Today, the quiet day for amendments, the downloader
 * @returns The baseline
 */
export async function loadBillBaseline(congress: number, listed: Array<{ id: string; updateDate?: string }>, options: BillBaselineOptions): Promise<BillBaseline> {
  const download = options.download ?? ((c: number, t: string) => downloadBillStatus(c, t, { retry: { attempts: 4 } }));
  const records = new Map<string, BillStatusRecord>();
  for (const type of billStatusTypes()) {
    for (const record of (await download(congress, type)).values()) {
      records.set(billId(record.detail.congress, record.detail.type, record.detail.number), record);
    }
  }
  const choice = chooseBillSources(listed, new Map([...records].map(([id, r]) => [id, r.detail.updateDate])), options.today, options.recentDays);
  const bills = new Map<string, BillStatusRecord>();
  const amendments = new Map<string, BaselineAmendment>();
  for (const id of choice.fromBulk) {
    const record = records.get(id)!;
    bills.set(id, record);
    for (const a of record.amendments) {
      if ((a.detail.latestAction?.actionDate ?? "9999") >= options.quietSince) continue;
      amendments.set(amendmentId(a.detail.congress, a.detail.type, a.detail.number), { ...a, source: record.source });
    }
  }
  const reasons = [...choice.fromApi.values()];
  const count = (r: ApiReason) => reasons.filter((x) => x === r).length;
  options.log?.(
    `${congress} Bill Status: ${records.size} files; ${choice.fromBulk.size} bills from bulk, ${choice.fromApi.size} from Congress.gov ` +
      `(${count("missing")} not in bulk, ${count("behind")} newer on Congress.gov, ${count("recent")} updated in the last days)`,
  );
  return { bills, amendments, choice };
}
