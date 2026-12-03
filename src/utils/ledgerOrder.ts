import { KhataTransaction } from '../types';

/**
 * Parses a ledger date string cleanly into epoch milliseconds.
 * Date-only YYYY-MM-DD strings are interpreted in local time (midnight) rather
 * than UTC midnight so they don't shift relative to local timestamps.
 */
export function parseLedgerTimeMs(value?: string): number {
  if (!value || typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const localDate = new Date(y, m - 1, d, 0, 0, 0, 0);
    const ms = localDate.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Generates a strictly monotonic sequence number for Khata transactions
 * so entries created in the same millisecond or edited to the same minute
 * always preserve the exact order they were entered.
 */
export function getNextKhataTxSeq(history?: ReadonlyArray<KhataTransaction>): number {
  const nowMs = Date.now();
  if (!Array.isArray(history) || history.length === 0) return nowMs;
  let maxSeq = 0;
  for (const tx of history) {
    if (tx && typeof tx.seq === 'number' && Number.isFinite(tx.seq) && tx.seq > maxSeq) {
      maxSeq = tx.seq;
    }
  }
  return Math.max(nowMs, maxSeq + 1);
}

/**
 * Canonical comparator for Khata transactions: Newest -> Oldest.
 * Breaks equal-date ties by exact creation time (`createdAt`), then monotonic `seq`,
 * and otherwise preserves array order (`0`) so synced/merged entries never flip.
 */
export function compareKhataTxNewestFirst(
  a: Pick<KhataTransaction, 'date' | 'createdAt' | 'seq'>,
  b: Pick<KhataTransaction, 'date' | 'createdAt' | 'seq'>
): number {
  const dateDiff = parseLedgerTimeMs(b.date) - parseLedgerTimeMs(a.date);
  if (dateDiff !== 0) return dateDiff;

  const ca = parseLedgerTimeMs(a.createdAt);
  const cb = parseLedgerTimeMs(b.createdAt);
  if (cb !== ca) return cb - ca;

  const sa = typeof a.seq === 'number' && Number.isFinite(a.seq) ? a.seq : 0;
  const sb = typeof b.seq === 'number' && Number.isFinite(b.seq) ? b.seq : 0;
  if (sb !== sa) return sb - sa;

  return 0;
}

/**
 * Returns a copy of `history` sorted deterministically Newest -> Oldest.
 */
export function sortKhataHistoryNewestFirst<T extends Pick<KhataTransaction, 'date' | 'createdAt' | 'seq'>>(
  history?: ReadonlyArray<T>
): T[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  return [...history].sort(compareKhataTxNewestFirst);
}

/**
 * Returns `history` in exact Oldest -> Newest chronological order for running balance math.
 * Reverses `sortKhataHistoryNewestFirst` instead of sorting ascending directly, so tied
 * timestamps are processed oldest-first and reversing back yields the exact newest-first order.
 */
export function getKhataHistoryChronologicalAsc<T extends Pick<KhataTransaction, 'date' | 'createdAt' | 'seq'>>(
  history?: ReadonlyArray<T>
): T[] {
  return sortKhataHistoryNewestFirst(history).reverse();
}
