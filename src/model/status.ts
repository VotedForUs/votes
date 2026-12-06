/**
 * Bill status from its latest action. Shared by the v2 bill-first code
 * (re-exported from `congress-api.ts`) and the v3 subject builders.
 */

/** Bill state derived from its latest action. */
export type BillState = "becameLaw" | "inProgress" | "rejected";

/** Substrings in latestAction.text that indicate the bill became law (excludes "Presented to President" etc.). */
const BECAME_LAW_PATTERNS = /became public law|signed by president\.?/i;

/** Substrings in latestAction.text that indicate the bill is rejected or dead (no longer in progress). */
const REJECTED_OR_DEAD_PATTERNS = [
  "failed of passage",
  "not agreed to in house",
  "not agreed to in senate",
  "vetoed by president",
  "pocket vetoed by president",
  "override attempt failed",
  "motion to proceed to consideration of measure rejected",
  "motion to proceed rejected",
  "cloture motion rejected",
] as const;

/**
 * Returns the current state of the bill from its latest action (and related data).
 * Single source of truth for becameLaw vs inProgress vs rejected.
 * Compatible with BillWithActions and any object with latestAction?: { text?: string }.
 */
export function getBillState(bill: { latestAction?: { text?: string } }): BillState {
  const text = (bill.latestAction?.text ?? "").trim();
  if (!text) return "inProgress";
  const lower = text.toLowerCase();
  if (BECAME_LAW_PATTERNS.test(text)) return "becameLaw";
  if (REJECTED_OR_DEAD_PATTERNS.some((pattern) => lower.includes(pattern))) return "rejected";
  if (lower.includes("motion to discharge") && lower.includes("rejected")) return "rejected";
  return "inProgress";
}

