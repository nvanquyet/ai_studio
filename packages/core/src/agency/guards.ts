/**
 * The dispatcher's loop guards. Pure, so each rule is tested on its own.
 *
 * - classifyError: a quota error waits for the reset; a "down" error (CLI missing, not signed in, bad key) takes the account
 *   out for 30 minutes and moves the work to the fallback at once instead of retrying the same broken account every minute.
 * - streaks: the same error N times in a row trips a breaker: a card is parked, the whole project is paused, and the reason
 *   is written to Reports/ops. Nothing loops silently.
 * - run budget: wake-ups per hour per project, and runs per backlog item across re-issues (a re-issued card keeps its count).
 */
export const QUOTA_ERROR = /session limit|usage limit|quota.{0,25}(?:exceed|exhaust|limit)|out of quota|rate.?limit|\b429\b|resource.exhausted|reached your .*limit|hit your limit/i;
export const DOWN_ERROR = /\bENOENT\b|is not recognized as an internal|command not found|not logged in|not authenticated|authentication (?:failed|error|required)|unauthori[sz]ed|\b401\b|invalid (?:api|x-api) key|please run \/login|login required|no credentials|credentials? (?:not found|missing|expired)|token (?:has )?expired/i;
/** Expected control flow, never counted as a fault. */
const BENIGN = /Paused or Client input changed|Routing changed|Waiting for revised work|QA waiting for the machine|Reviewed change moved/i;

export type ErrorKind = 'quota' | 'down' | 'other';
export function classifyError(text: string): ErrorKind {
  if (QUOTA_ERROR.test(text)) return 'quota';
  if (DOWN_ERROR.test(text)) return 'down';
  return 'other';
}

/** The same fault with different ids, hashes, times or counts gets the same key. */
export function errorKey(text: string): string {
  return text.replace(/\b[0-9a-f]{7,64}\b/gi, '#').replace(/\b[A-Z]{2,8}-\d+\b/g, 'ISSUE').replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 160);
}

export interface Streak { key: string; count: number }
/** Next streak after an error; benign errors leave it unchanged. */
export function bump(prev: Streak | undefined, text: string): Streak | undefined {
  if (BENIGN.test(text)) return prev;
  const key = errorKey(text);
  return prev?.key === key ? { key, count: prev.count + 1 } : { key, count: 1 };
}

export const BREAKER = {
  /** identical project-level errors (planning, sync, Paperclip) in a row before the project pauses itself */
  project: 5,
  /** identical errors on one card in a row before it is parked */
  card: 3,
  /** runs one backlog item may use across re-issues before it is parked for good (until a new Client intent) */
  itemRuns: 12,
  /** minutes an account stays out after a "down" error */
  downMinutes: 30,
};

/** Wake-ups of the last hour (pruned) and whether one more is allowed. */
export function hourBudget(log: readonly number[] | undefined, max: number, now = Date.now()): { log: number[]; allowed: boolean } {
  const recent = (log ?? []).filter((t) => now - t < 3600_000);
  return { log: recent, allowed: recent.length < max };
}
