import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Cloud,
  CloudOff,
  AlertCircle,
  RefreshCw,
  Download,
  X,
  CheckCircle2,
  Clock,
  HardDrive,
  Gauge,
} from 'lucide-react';
import { AppData, PendingWriteOp } from '../types';
import {
  subscribeSyncStatus,
  getSyncStatusSnapshot,
  processPendingWritesQueue,
  downloadJsonBackup,
  loadStoredData,
  calculateStorageUsageStats,
  isNeutralQueueNote,
  readOfflineSaleJournal,
  toValidFirestoreDocId,
  SUB_COLLECTIONS,
  SyncStatusSnapshot,
} from '../utils/storage';
import {
  setQuotaExceededFlag,
  setLastCloudError,
  isFirestoreInternalAssertionError,
  recoverCorruptedFirestoreInstance,
  FIREBASE_FREE_DAILY_WRITES_LIMIT,
  FIREBASE_FREE_DAILY_READS_LIMIT,
  formatTimeUntilQuotaReset,
} from '../utils/firebase';

export interface OnlineStatusBadgeProps {
  onRefreshData?: () => void | Promise<void>;
  appData?: AppData;
}

type SyncQueueFilter = 'all' | 'local' | 'stuck';

interface DescribedSyncEntry {
  key: string;
  title: string;
  subtitle: string;
  typeLabel: string;
  opVerb: 'save' | 'delete';
  statusKind: 'local' | 'stuck';
  reasonText?: string;
  friendlyHint?: string;
  path: string;
  retryCount: number;
  createdAt?: string;
  byteSize: number;
  isActivity: boolean;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return 'Just now';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function estimatePayloadBytes(data?: Record<string, unknown>): number {
  if (!data) return 0;
  try {
    return JSON.stringify(data).length;
  } catch {
    return 0;
  }
}

function formatFriendlyErrorHint(err?: string, byteSize?: number): string | undefined {
  if (!err) return undefined;
  const lower = err.toLowerCase();
  if (lower.includes('exceeds the maximum allowed size')) {
    return `Photo size (${formatByteSize(byteSize || 0)}) 1 MB limit se barri thi. "Retry now" dabane par auto-compress ho kar upload ho jayegi.`;
  }
  if (lower.includes('quota') || lower.includes('resource-exhausted')) {
    return 'Firebase daily quota limit ki wajah se temporarily ruki hai — quota reset par auto-sync hogi.';
  }
  if (lower.includes('timed out')) {
    return 'Internet slow hone ki wajah se server reply time out hua — dobara koshish hogi.';
  }
  if (lower.includes('internal assertion failed') || lower.includes('unexpected state (id:')) {
    return 'Firestore browser connection temporarily reset ho raha hai — "Retry now" dabayein, pending entries auto-sync ho jayengi.';
  }
  if (lower.includes('permission') || lower.includes('unauthenticated')) {
    return 'Cloud permission ya login session verify nahi ho saka.';
  }
  return undefined;
}

function describePendingOp(op: PendingWriteOp, storeData: AppData | null): DescribedSyncEntry {
  const segments = op.path.split('/').filter(Boolean);
  const subCol = segments.length >= 4 ? segments[2] : '';
  const docId = segments.length >= 4 ? segments[3] : segments[1] || op.path;
  const d = (op.data || {}) as Record<string, unknown>;
  const byteSize = op.op === 'delete' ? 0 : estimatePayloadBytes(op.data);
  const neutral = isNeutralQueueNote(op.lastError);
  const statusKind: 'local' | 'stuck' = op.lastError && !neutral ? 'stuck' : 'local';
  const isActivity = subCol === SUB_COLLECTIONS.ACTIVITIES;

  let title = docId;
  let subtitle = op.op === 'delete' ? 'Delete pending sync' : 'Saved locally';
  let typeLabel = 'SYNC';

  if (segments.length <= 2) {
    typeLabel = 'SETTINGS';
    title = 'Shop Settings & Store Config';
    subtitle = 'Store configuration / delete sync update';
  } else if (subCol === SUB_COLLECTIONS.MEDIA) {
    typeLabel = 'PHOTO';
    if (docId === 'BRAND_LOGOS') {
      title = 'Shop Logos / Brand Photos';
      subtitle = 'Settings header & invoice logos';
    } else {
      const isCustPhoto = docId.endsWith('_cust');
      const isInvPhoto = docId.endsWith('_inv');
      const baseId = docId.replace(/(_img|_cust|_inv)$/i, '');

      const matchedInv = storeData?.inventory?.find(
        it => toValidFirestoreDocId(it.id, 'STK') === baseId
      );
      const matchedKhata = !matchedInv
        ? storeData?.khata?.find(k => toValidFirestoreDocId(k.id, 'KHT') === baseId)
        : undefined;
      const matchedExp =
        !matchedInv && !matchedKhata
          ? storeData?.expenses?.find(e => toValidFirestoreDocId(e.id, 'EXP') === baseId)
          : undefined;
      const matchedPur =
        !matchedInv && !matchedKhata && !matchedExp
          ? storeData?.supplierPurchases?.find(
              p => toValidFirestoreDocId(p.id || p.billNo, 'PUR') === baseId
            )
          : undefined;

      if (matchedInv) {
        title = isCustPhoto
          ? `Customer ID Photo: ${matchedInv.name}`
          : `Product Photo: ${matchedInv.name}`;
        subtitle = [
          matchedInv.category,
          matchedInv.condition === 'Used' ? 'Used Mobile' : null,
          byteSize > 0 ? formatByteSize(byteSize) : null,
        ]
          .filter(Boolean)
          .join(' • ');
      } else if (matchedKhata) {
        title = `Party Photo: ${matchedKhata.name}`;
        subtitle = [matchedKhata.phone, byteSize > 0 ? formatByteSize(byteSize) : null]
          .filter(Boolean)
          .join(' • ');
      } else if (matchedExp) {
        title = `Expense Receipt Photo: ${matchedExp.description}`;
        subtitle = [
          `Rs. ${Number(matchedExp.amount || 0).toLocaleString()}`,
          byteSize > 0 ? formatByteSize(byteSize) : null,
        ]
          .filter(Boolean)
          .join(' • ');
      } else if (matchedPur) {
        title = `Purchase Invoice Photo: #${matchedPur.billNo}`;
        subtitle = [
          matchedPur.partyName,
          byteSize > 0 ? formatByteSize(byteSize) : null,
        ]
          .filter(Boolean)
          .join(' • ');
      } else {
        title = isInvPhoto
          ? `Invoice Photo (${baseId})`
          : isCustPhoto
          ? `Customer Photo (${baseId})`
          : `Media Photo (${baseId})`;
        subtitle = byteSize > 0 ? `Image size: ${formatByteSize(byteSize)}` : 'Queued photo upload';
      }
    }
  } else if (subCol === SUB_COLLECTIONS.SALES) {
    typeLabel = 'SALE';
    const invNo = String(d.invNo || docId);
    const matched = storeData?.sales?.find(
      s => s.invNo === invNo || toValidFirestoreDocId(s.invNo, 'INV') === docId
    );
    const custName = String(d.custName || matched?.custName || 'Walk-in Customer');
    const grandTotal = Number(d.grandTotal ?? matched?.grandTotal ?? 0);
    title = `Sale Bill #${invNo}`;
    subtitle = `${custName} • Rs. ${grandTotal.toLocaleString()}`;
  } else if (subCol === SUB_COLLECTIONS.INVENTORY) {
    typeLabel = 'STOCK';
    const matched = storeData?.inventory?.find(
      it => it.id === d.id || toValidFirestoreDocId(it.id, 'STK') === docId
    );
    const name = String(d.name || matched?.name || docId);
    const qty = d.qty !== undefined ? Number(d.qty) : matched?.qty;
    const cat = String(d.category || matched?.category || '');
    const isSaleDelta = Boolean(d._saleInvDelta);
    title = op.op === 'delete' ? `Delete Stock: ${name}` : isSaleDelta ? `Stock Qty Update: ${name}` : `Inventory: ${name}`;
    subtitle = [
      cat || null,
      qty !== undefined ? `Qty: ${qty}` : null,
    ]
      .filter(Boolean)
      .join(' • ') || 'Product record';
  } else if (subCol === SUB_COLLECTIONS.KHATA) {
    typeLabel = 'KHATA';
    const matched = storeData?.khata?.find(
      k => k.id === d.id || toValidFirestoreDocId(k.id, 'KHT') === docId
    );
    const name = String(d.name || matched?.name || docId);
    const balance = d.balance !== undefined ? Number(d.balance) : matched?.balance;
    title = op.op === 'delete' ? `Delete Party: ${name}` : `Khata: ${name}`;
    subtitle =
      balance !== undefined ? `Balance: Rs. ${balance.toLocaleString()}` : 'Customer ledger update';
  } else if (subCol === SUB_COLLECTIONS.PURCHASES) {
    typeLabel = 'INWARD';
    const matched = storeData?.supplierPurchases?.find(
      p => toValidFirestoreDocId(p.id || p.billNo, 'PUR') === docId
    );
    const billNo = String(d.billNo || matched?.billNo || docId);
    const party = String(d.partyName || matched?.partyName || 'Supplier');
    const total = Number(d.totalAmount ?? matched?.totalAmount ?? 0);
    title = `Stock Inward #${billNo}`;
    subtitle = `${party}${total ? ` • Rs. ${total.toLocaleString()}` : ''}`;
  } else if (subCol === SUB_COLLECTIONS.EXPENSES) {
    typeLabel = 'EXPENSE';
    const matched = storeData?.expenses?.find(
      e => toValidFirestoreDocId(e.id, 'EXP') === docId
    );
    const desc = String(d.description || matched?.description || docId);
    const amt = Number(d.amount ?? matched?.amount ?? 0);
    title = `Expense: ${desc}`;
    subtitle = amt ? `Rs. ${amt.toLocaleString()}` : 'Expense entry';
  } else if (subCol === SUB_COLLECTIONS.DAILY_CLOSINGS) {
    typeLabel = 'CLOSING';
    const dt = String(d.date || docId);
    title = `Daily Closing (${dt})`;
    subtitle = 'Cash register closing record';
  } else if (subCol === SUB_COLLECTIONS.SALES_RETURNS) {
    typeLabel = 'RETURN';
    const retNo = String(d.returnNo || docId);
    const cust = String(d.custName || '');
    title = `Sales Return #${retNo}`;
    subtitle = cust || 'Return invoice';
  } else if (subCol === SUB_COLLECTIONS.STOCK_ADJUSTMENTS) {
    typeLabel = 'ADJUST';
    title = `Stock Adjustment: ${String(d.productName || d.reason || docId)}`;
    subtitle = d.qtyDelta !== undefined ? `Qty change: ${d.qtyDelta}` : 'Stock adjustment';
  } else if (subCol === SUB_COLLECTIONS.PURCHASES_LEDGER) {
    typeLabel = 'LEDGER';
    title = `Purchase Ledger: ${String(d.partyName || d.description || docId)}`;
    subtitle = d.amount !== undefined ? `Rs. ${Number(d.amount).toLocaleString()}` : 'Supplier ledger';
  } else if (subCol === SUB_COLLECTIONS.IMEI_RECORDS) {
    typeLabel = 'IMEI';
    title = `IMEI: ${String(d.imei || docId)}`;
    subtitle = String(d.productName || d.status || 'IMEI record');
  } else if (subCol === SUB_COLLECTIONS.ACTIVITIES) {
    typeLabel = 'LOG';
    title = String(d.action || d.details || `Activity (${docId})`);
    subtitle = String(d.category || 'Activity log');
  }

  return {
    key: op.id,
    title,
    subtitle,
    typeLabel,
    opVerb: op.op === 'delete' ? 'delete' : 'save',
    statusKind,
    reasonText: op.lastError || (statusKind === 'local' ? 'Local device par save hai — cloud sync ka intezar' : undefined),
    friendlyHint: statusKind === 'stuck' ? formatFriendlyErrorHint(op.lastError, byteSize) : undefined,
    path: op.path,
    retryCount: op.retryCount || 0,
    createdAt: op.createdAt,
    byteSize,
    isActivity,
  };
}

export const OnlineStatusBadge: React.FC<OnlineStatusBadgeProps> = ({
  onRefreshData,
  appData,
}) => {
  const [status, setStatus] = useState<SyncStatusSnapshot>(() => getSyncStatusSnapshot());
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false);
  const [retrying, setRetrying] = useState<boolean>(false);
  const [queueFilter, setQueueFilter] = useState<SyncQueueFilter>('all');
  const [deviceQuotaEstimate, setDeviceQuotaEstimate] = useState<{ usedMb: number; quotaMb: number } | null>(null);

  useEffect(() => {
    const unsub = subscribeSyncStatus((snap) => {
      setStatus(snap);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!detailsOpen) return;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then(est => {
          if (est.usage !== undefined && est.quota !== undefined) {
            setDeviceQuotaEstimate({
              usedMb: est.usage / (1024 * 1024),
              quotaMb: est.quota / (1024 * 1024),
            });
          }
        })
        .catch(() => {});
    }
  }, [detailsOpen]);

  useEffect(() => {
    if (!detailsOpen) return;
    const handleHardwareBack = (e: Event) => {
      e.preventDefault();
      setDetailsOpen(false);
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [detailsOpen]);

  const resolvedStoreData = useMemo(() => {
    if (!detailsOpen) return appData || null;
    return appData || loadStoredData();
  }, [detailsOpen, appData]);

  const syncEntries = useMemo<DescribedSyncEntry[]>(() => {
    if (!detailsOpen) return [];
    const entries = status.pendingOps.map(op => describePendingOp(op, resolvedStoreData));

    // Include any offline journal sales not already represented in pendingOps
    try {
      const journal = readOfflineSaleJournal();
      if (journal.sales.length > 0) {
        const pendingSalePaths = new Set(
          status.pendingOps
            .filter(op => op.path.includes(`/${SUB_COLLECTIONS.SALES}/`))
            .map(op => op.path)
        );
        for (const s of journal.sales) {
          const docId = toValidFirestoreDocId(s.invNo, 'INV');
          const alreadyQueued = Array.from(pendingSalePaths).some(p => p.endsWith(`/${docId}`));
          if (!alreadyQueued) {
            entries.push({
              key: `journal_${s.invNo}`,
              title: `Sale Bill #${s.invNo} (Offline Backup)`,
              subtitle: `${s.custName || 'Walk-in Customer'} • Rs. ${Number(s.grandTotal || 0).toLocaleString()}`,
              typeLabel: 'SALE',
              opVerb: 'save',
              statusKind: 'local',
              reasonText: 'Offline sale journal mein safe hai — cloud sync par upload hogi',
              path: `offline_journal/sales/${docId}`,
              retryCount: 0,
              createdAt: s.updatedAt || s.date,
              byteSize: 0,
              isActivity: false,
            });
          }
        }
      }
    } catch {
      // ignore offline journal read error
    }

    // Order: stuck errors first, then business records, then activity logs
    return entries.sort((a, b) => {
      if (a.statusKind !== b.statusKind) return a.statusKind === 'stuck' ? -1 : 1;
      if (a.isActivity !== b.isActivity) return a.isActivity ? 1 : -1;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  }, [detailsOpen, status.pendingOps, resolvedStoreData]);

  const handleRetryNow = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const hadPendingBefore = status.pendingCount > 0;
      const hadAssertionErr =
        isFirestoreInternalAssertionError(status.lastError) ||
        status.pendingOps.some(op => isFirestoreInternalAssertionError(op.lastError));
      setQuotaExceededFlag(false);
      setLastCloudError(null);
      if (hadAssertionErr) {
        await recoverCorruptedFirestoreInstance();
      }
      const flushRes = await processPendingWritesQueue({ manualRetry: true });
      const snapAfter = getSyncStatusSnapshot();
      // Only run parity check when there were no pending writes before Retry (avoids burning reads after flushing queue)
      if (
        onRefreshData &&
        !hadPendingBefore &&
        !snapAfter.isQuotaExceeded &&
        flushRes.failed === 0 &&
        snapAfter.pendingCount === 0
      ) {
        await Promise.resolve(onRefreshData());
      }
    } finally {
      setTimeout(() => setRetrying(false), 300);
    }
  };

  const handleDownloadBackup = () => {
    const targetData = appData || loadStoredData();
    downloadJsonBackup(targetData, 'mobile_pos_pro_backup_');
  };

  const queuedError = status.pendingOps.find(
    (op) => op.lastError && !isNeutralQueueNote(op.lastError)
  )?.lastError;
  const effectiveLastError = status.lastError || queuedError || null;
  const hasCloudError = Boolean(effectiveLastError || status.isQuotaExceeded);
  const isOffline = !status.isOnline;
  const isSyncingOrPending = status.isSyncing || status.pendingCount > 0 || retrying;
  const isAnonymousAuthDisabled = Boolean(
    effectiveLastError &&
      (effectiveLastError.includes('Anonymous Auth') ||
        effectiveLastError.includes('operation-not-allowed') ||
        effectiveLastError.includes('admin-restricted-operation'))
  );

  const writesToday = status.dailyUsage?.writesToday || 0;
  const readsToday = status.dailyUsage?.readsToday || 0;
  const quotaReason = status.dailyUsage?.quotaReason || 'unknown';
  const rawQuotaError = status.dailyUsage?.lastRawQuotaError;
  const isServerQuotaFull = Boolean(status.isQuotaExceeded || status.dailyUsage?.serverQuotaFull);
  const isServerWriteQuotaFull = isServerQuotaFull && quotaReason === 'write';
  const isServerReadQuotaFull = isServerQuotaFull && quotaReason === 'read';
  const isServerRateLimit = isServerQuotaFull && quotaReason === 'rate';
  const writePct = isServerWriteQuotaFull
    ? 100
    : Math.min(100, Math.round((writesToday / FIREBASE_FREE_DAILY_WRITES_LIMIT) * 100));
  const readPct = isServerReadQuotaFull
    ? 100
    : Math.min(100, Math.round((readsToday / FIREBASE_FREE_DAILY_READS_LIMIT) * 100));

  let badgeClasses =
    'bg-emerald-50 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100';
  let dotClasses = 'bg-emerald-500';
  let labelText = 'Synced';

  if (isOffline) {
    badgeClasses = 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200';
    dotClasses = 'bg-slate-500';
    labelText = status.pendingCount > 0 ? `Offline (${status.pendingCount} pending)` : 'Offline';
  } else if (status.isQuotaExceeded) {
    badgeClasses = 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100';
    dotClasses = 'bg-rose-500';
    labelText = isServerRateLimit ? 'Rate Limit (Local Safe)' : 'Quota Full (Local Safe)';
  } else if (hasCloudError) {
    badgeClasses = 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100';
    dotClasses = 'bg-rose-500';
    labelText = 'Cloud error – tap for details';
  } else if (isSyncingOrPending) {
    badgeClasses = 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100';
    dotClasses = 'bg-amber-500';
    labelText = `Syncing… (${status.pendingCount} pending)`;
  }

  let offlineReasonTitle = 'Cloud Sync Live';
  let offlineReasonDetail = 'Data is saving to both LocalStorage/IndexedDB and Cloud Firestore in real time.';
  if (status.offlineReason === 'no_internet') {
    offlineReasonTitle = 'Internet Disconnected (No Network)';
    offlineReasonDetail =
      'Aapke device ka internet (Wi-Fi / Data) band hai. Nayi entries LocalStorage aur IndexedDB mein save ho rahi hain aur internet aatay hi cloud par upload hongi.';
  } else if (status.offlineReason === 'quota_exceeded') {
    if (isServerReadQuotaFull) {
      offlineReasonTitle = 'Firebase Free Daily Read Limit Full (RESOURCE_EXHAUSTED)';
      offlineReasonDetail =
        'Aaj ki Firebase Free Tier daily read/query limit (50,000 reads/day — tamam devices par shared) poori ho chuki hai. Aapka data is waqt LocalStorage aur IndexedDB mein bilkul safe hai aur reset hotay hi auto-sync hoga.';
    } else if (isServerRateLimit) {
      offlineReasonTitle = 'Firebase Temporary Rate Limit (429 / RESOURCE_EXHAUSTED)';
      offlineReasonDetail =
        'Server par temporary request burst limit aayi hai (daily quota khatam nahi hui). Aapka data local save ho raha hai aur 5 minute mein ya Retry dabane par sync ho jayega.';
    } else if (isServerWriteQuotaFull) {
      offlineReasonTitle = 'Firebase Free Daily Write Limit Full (RESOURCE_EXHAUSTED)';
      offlineReasonDetail =
        'Aaj ki Firebase Free Tier daily write limit (20,000 writes/day — tamam devices par shared) poori ho chuki hai. Aapka data is waqt LocalStorage aur IndexedDB mein safe ho raha hai aur reset hotay hi auto-sync hoga.';
    } else {
      offlineReasonTitle = 'Firebase Server Quota Exceeded (RESOURCE_EXHAUSTED)';
      offlineReasonDetail =
        'Firebase server ne aaj ka free quota limit block kiya hai (ye limit tamam devices/tabs mein shared hoti hai). Aapka data LocalStorage aur IndexedDB mein safe ho raha hai aur reset hotay hi auto-sync hoga.';
    }
  } else if (status.offlineReason === 'auth_blocked') {
    offlineReasonTitle = 'Firebase Authentication Blocked';
    offlineReasonDetail =
      'Firebase Anonymous Auth sign-in block hui hai. LocalStorage aur IndexedDB backup active hai, lekin cloud sync ke liye Auth check karein.';
  } else if (status.offlineReason === 'cloud_error') {
    offlineReasonTitle = 'Cloud Connection / Sync Error';
    offlineReasonDetail =
      effectiveLastError ||
      'Firestore server write temporary fail hui. Changes LocalStorage/IndexedDB queue mein save hain aur auto-retry honge.';
  }

  const isCloudLive = !isOffline && !hasCloudError && status.pendingCount === 0;
  const stuckEntriesCount = syncEntries.filter(e => e.statusKind === 'stuck').length;
  const localSavedCount = syncEntries.filter(e => e.statusKind === 'local').length;
  const filteredEntries = syncEntries.filter(e => {
    if (queueFilter === 'stuck') return e.statusKind === 'stuck';
    if (queueFilter === 'local') return e.statusKind === 'local';
    return true;
  });
  const visibleEntries = filteredEntries.slice(0, 80);

  return (
    <>
      <button
        type="button"
        onClick={() => setDetailsOpen(true)}
        className={`inline-flex items-center justify-center gap-1.5 w-7 h-7 sm:w-auto sm:h-auto sm:px-2.5 sm:py-1 rounded-full text-[11px] font-bold border transition cursor-pointer active:scale-95 shadow-2xs shrink-0 ${badgeClasses}`}
        title="Tap for cloud sync status, quota usage, local vs online backup status, and pending writes queue"
      >
        <span className="relative flex h-2 w-2 shrink-0">
          {!isOffline && !hasCloudError && (
            <span
              className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${dotClasses}`}
            />
          )}
          <span className={`relative inline-flex rounded-full h-2 w-2 ${dotClasses}`} />
        </span>

        {isOffline ? (
          <CloudOff className="hidden sm:block w-3.5 h-3.5 text-slate-600 shrink-0" />
        ) : hasCloudError ? (
          <AlertCircle className="hidden sm:block w-3.5 h-3.5 text-rose-600 shrink-0" />
        ) : isSyncingOrPending ? (
          <RefreshCw className="hidden sm:block w-3.5 h-3.5 text-amber-600 animate-spin shrink-0" />
        ) : (
          <Cloud className="hidden sm:block w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}

        <span className="hidden sm:inline whitespace-nowrap">{labelText}</span>
        {isSyncingOrPending && status.pendingCount > 0 && (
          <span className="sm:hidden text-[9px] font-black tabular-nums leading-none">
            {status.pendingCount}
          </span>
        )}
      </button>

      {detailsOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-2.5 sm:p-4 glass-modal-backdrop"
          onClick={() => setDetailsOpen(false)}
        >
          <div
            className="glass-modal-panel animate-modal-pop rounded-2xl max-w-lg w-full p-4 sm:p-5 space-y-3.5 my-auto max-h-[82dvh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`p-2 rounded-xl ${
                    hasCloudError
                      ? 'bg-rose-100 text-rose-700'
                      : isOffline
                      ? 'bg-slate-100 text-slate-700'
                      : isSyncingOrPending
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  {isOffline ? (
                    <CloudOff className="w-5 h-5" />
                  ) : hasCloudError ? (
                    <AlertCircle className="w-5 h-5" />
                  ) : (
                    <Cloud className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="font-black text-slate-900 text-sm sm:text-base">
                    Cloud Sync, Quota & Backup Status
                  </h3>
                  <p className="text-[11px] text-slate-500 font-medium">
                    Status: <span className="font-bold text-slate-800">{labelText}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto pr-1 flex-1">
              {/* Storage Mode: Local vs Online */}
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 bg-emerald-50/70 rounded-xl border border-emerald-200">
                  <span className="text-[10px] font-bold uppercase text-emerald-700 block">
                    Local Backup (Device)
                  </span>
                  <span className="font-extrabold text-emerald-900 flex items-center gap-1.5 mt-0.5">
                    <HardDrive className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    IndexedDB + LocalStorage
                  </span>
                  <span className="text-[10px] text-emerald-700 block mt-0.5">
                    Active • Saved: {formatShortTime(status.lastLocalSaveAt)}
                  </span>
                </div>

                <div
                  className={`p-3 rounded-xl border ${
                    isCloudLive
                      ? 'bg-emerald-50/70 border-emerald-200'
                      : 'bg-amber-50/80 border-amber-200'
                  }`}
                >
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">
                    Online Cloud Backup
                  </span>
                  <span className="font-extrabold text-slate-900 flex items-center gap-1.5 mt-0.5">
                    {isCloudLive ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> Live Online
                      </>
                    ) : isOffline ? (
                      <>
                        <CloudOff className="w-3.5 h-3.5 text-slate-600 shrink-0" /> Offline (Local Only)
                      </>
                    ) : (
                      <>
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" /> Paused (Local Only)
                      </>
                    )}
                  </span>
                  <span className="text-[10px] text-slate-600 block mt-0.5">
                    Internet: {status.isOnline ? 'Connected' : 'Disconnected'} • {syncEntries.length} pending
                  </span>
                </div>
              </div>

              {/* Exact Why-Offline / Pause Reason */}
              {(status.offlineReason !== 'online' || hasCloudError) && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-extrabold text-rose-800">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>Why Cloud Backup Paused / Offline</span>
                    </div>
                    {(status.lastErrorAt || status.dailyUsage?.lastServerQuotaAt) && (
                      <span className="text-[10px] text-rose-700 font-semibold tabular-nums">
                        {formatShortTime(status.lastErrorAt || status.dailyUsage?.lastServerQuotaAt)}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-bold text-rose-900">{offlineReasonTitle}</p>
                  <p className="text-[11px] leading-relaxed text-rose-800">{offlineReasonDetail}</p>
                  {(effectiveLastError || rawQuotaError) && (
                    <p className="text-[10px] font-mono bg-white/70 border border-rose-200/70 rounded-lg p-2 break-words text-rose-800">
                      Detail: {effectiveLastError || rawQuotaError}
                    </p>
                  )}
                  {isAnonymousAuthDisabled && (
                    <div className="pt-2 border-t border-rose-200/80 text-[11px] text-rose-900 space-y-1">
                      <p className="font-bold">How to fix in 10 seconds:</p>
                      <ol className="list-decimal list-inside space-y-0.5 text-rose-800">
                        <li>Open Firebase Console → Authentication → Sign-in method</li>
                        <li>Click <strong>Anonymous</strong>, toggle <strong>Enable</strong>, and click <strong>Save</strong></li>
                        <li>Return here and click <strong>Retry now</strong></li>
                      </ol>
                      <a
                        href="https://console.firebase.google.com/project/gen-lang-client-0220210628/authentication/providers"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block mt-1 font-bold text-blue-700 underline hover:text-blue-900"
                      >
                        Open Firebase Authentication Settings →
                      </a>
                    </div>
                  )}
                </div>
              )}

              {/* Local Save vs Atki Hui (Stuck) Entries List */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-700">
                      Local Save &amp; Atki Hui Entries ({syncEntries.length})
                    </h4>
                    {syncEntries.length > 0 && (
                      <p className="text-[10px] text-slate-500">
                        {localSavedCount} local save (waiting sync) • {stuckEntriesCount} atki hui (error)
                      </p>
                    )}
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Auto-retries every 30s
                  </span>
                </div>

                {syncEntries.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setQueueFilter('all')}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        queueFilter === 'all'
                          ? 'bg-slate-800 text-white border-slate-800'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      Sab ({syncEntries.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setQueueFilter('local')}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        queueFilter === 'local'
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                      }`}
                    >
                      Local Save ({localSavedCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setQueueFilter('stuck')}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        queueFilter === 'stuck'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                      }`}
                    >
                      Atki Hui / Stuck ({stuckEntriesCount})
                    </button>
                  </div>
                )}

                {syncEntries.length === 0 ? (
                  <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Koi entry local pending ya atki hui nahi hai — sab Cloud par sync hai.</span>
                  </div>
                ) : visibleEntries.length === 0 ? (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-500 text-center">
                    Is filter mein koi entry nahi hai.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {visibleEntries.map((entry) => {
                      const isStuck = entry.statusKind === 'stuck';
                      return (
                        <div
                          key={entry.key}
                          className={`p-2.5 rounded-xl border text-[11px] space-y-1 ${
                            isStuck
                              ? 'bg-rose-50/80 border-rose-200'
                              : 'bg-amber-50/60 border-amber-200/80'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase shrink-0 ${
                                  isStuck
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-amber-500 text-white'
                                }`}
                              >
                                {isStuck ? 'Atki Hui' : 'Local Save'}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-white/90 border border-slate-200 text-slate-700 text-[9px] font-black uppercase shrink-0">
                                {entry.typeLabel}
                              </span>
                              <span className="font-extrabold text-slate-900 truncate" title={entry.title}>
                                {entry.title}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                              {formatShortTime(entry.createdAt)}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[10px] text-slate-600">
                            <span className="truncate">{entry.subtitle}</span>
                            {entry.retryCount > 0 && (
                              <span className="tabular-nums text-slate-500 shrink-0">
                                Retries: {entry.retryCount}
                              </span>
                            )}
                          </div>

                          {entry.friendlyHint && (
                            <p className="text-[10px] font-bold text-rose-800 bg-white/80 border border-rose-200 rounded-lg px-2 py-1 leading-snug">
                              {entry.friendlyHint}
                            </p>
                          )}

                          {entry.reasonText && (
                            <p
                              className={`text-[10px] break-words leading-snug ${
                                isStuck ? 'text-rose-700' : 'text-amber-800'
                              }`}
                            >
                              {entry.reasonText}
                            </p>
                          )}

                          <p className="font-mono text-[9px] text-slate-400 truncate" title={entry.path}>
                            {entry.path}
                          </p>
                        </div>
                      );
                    })}
                    {filteredEntries.length > visibleEntries.length && (
                      <p className="text-[10px] text-slate-400 text-center py-1">
                        Showing {visibleEntries.length} of {filteredEntries.length} items
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Daily Quota & Usage Meter */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-extrabold text-slate-800">
                    <Gauge className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Today&apos;s Firebase Quota ({status.dailyUsage?.pacificDate})</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                      isServerQuotaFull
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {isServerQuotaFull ? 'Limit Full Today' : 'Within Free Limit'}
                  </span>
                </div>

                <div className="space-y-2">
                  <div>
                    <div className="flex justify-between text-[11px] font-semibold text-slate-700">
                      <span>Writes (This device today)</span>
                      <span className="tabular-nums">
                        {writesToday.toLocaleString()} / {FIREBASE_FREE_DAILY_WRITES_LIMIT.toLocaleString()}
                        {isServerWriteQuotaFull ? ' (Server Quota Full)' : ` (${writePct}%)`}
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden mt-1">
                      <div
                        className={`h-full transition-all ${
                          isServerWriteQuotaFull || writePct >= 85
                            ? 'bg-rose-500'
                            : writePct >= 50
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.max(writePct, isServerWriteQuotaFull ? 100 : 2)}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px] font-semibold text-slate-600">
                      <span>Reads (This device today)</span>
                      <span className="tabular-nums">
                        {readsToday.toLocaleString()} / {FIREBASE_FREE_DAILY_READS_LIMIT.toLocaleString()}
                        {isServerReadQuotaFull ? ' (Server Quota Full)' : ` (${readPct}%)`}
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden mt-1">
                      <div
                        className={`h-full transition-all ${
                          isServerReadQuotaFull || readPct >= 85
                            ? 'bg-rose-500'
                            : readPct >= 50
                            ? 'bg-amber-500'
                            : 'bg-blue-500'
                        }`}
                        style={{ width: `${Math.max(readPct, isServerReadQuotaFull ? 100 : 2)}%` }}
                      />
                    </div>
                  </div>
                </div>

                <p className="text-[10px] text-slate-500 leading-snug">
                  Free quota resets in <strong>{formatTimeUntilQuotaReset()}</strong>. Estimated Read Units above track this device only (4 KB = 1 unit, so photo docs use ~15–35 units); Firebase&apos;s 50,000/day limit is shared across all devices/tabs.
                </p>
              </div>

              {/* Photo & Cloud Database Storage Space Card */}
              {(() => {
                const storageStats = calculateStorageUsageStats(appData || loadStoredData());
                const totalMb = storageStats.totalBytes / (1024 * 1024);
                const photoMb = storageStats.photoBytes / (1024 * 1024);
                const textMb = storageStats.textBytes / (1024 * 1024);
                const remainingMb = storageStats.remainingBytes / (1024 * 1024);
                const limitMb = storageStats.firestoreFreeLimitBytes / (1024 * 1024);
                const pct = Math.min(100, Math.max(0.5, storageStats.usedPercent));

                return (
                  <div className="p-3.5 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-black uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
                        <HardDrive className="w-3.5 h-3.5 text-indigo-600" />
                        Photos &amp; Free Cloud Storage
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-black tabular-nums">
                        {remainingMb >= 1024
                          ? `${(remainingMb / 1024).toFixed(2)} GB Free`
                          : `${remainingMb.toFixed(1)} MB Free`}
                      </span>
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] font-bold text-slate-700">
                        <span>Total Used (Photos + Data)</span>
                        <span className="tabular-nums">
                          {totalMb.toFixed(2)} MB / {limitMb.toLocaleString()} MB ({storageStats.usedPercent.toFixed(2)}%)
                        </span>
                      </div>
                      <div className="w-full h-2 bg-white border border-indigo-200/80 rounded-full overflow-hidden mt-1">
                        <div
                          className={`h-full transition-all ${
                            pct >= 85 ? 'bg-rose-500' : pct >= 60 ? 'bg-amber-500' : 'bg-indigo-600'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-[10px] pt-0.5">
                      <div className="bg-white rounded-lg p-1.5 border border-indigo-100">
                        <span className="text-slate-400 block font-semibold">Saved Photos</span>
                        <span className="font-extrabold text-slate-900 tabular-nums">
                          {storageStats.photoCount} ({photoMb.toFixed(2)} MB)
                        </span>
                      </div>
                      <div className="bg-white rounded-lg p-1.5 border border-indigo-100">
                        <span className="text-slate-400 block font-semibold">Text &amp; Bills</span>
                        <span className="font-extrabold text-slate-900 tabular-nums">
                          {textMb.toFixed(2)} MB
                        </span>
                      </div>
                      <div className="bg-white rounded-lg p-1.5 border border-indigo-100">
                        <span className="text-slate-400 block font-semibold">More Photos Left</span>
                        <span className="font-extrabold text-emerald-700 tabular-nums">
                          ~{storageStats.estimatedRemainingPhotos.toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {deviceQuotaEstimate && (
                      <p className="text-[10px] text-indigo-800/80 font-medium">
                        Device Offline Cache: {deviceQuotaEstimate.usedMb.toFixed(2)} MB used of{' '}
                        {deviceQuotaEstimate.quotaMb >= 1024
                          ? `${(deviceQuotaEstimate.quotaMb / 1024).toFixed(1)} GB`
                          : `${deviceQuotaEstimate.quotaMb.toFixed(0)} MB`}{' '}
                        browser space
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={handleDownloadBackup}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download backup</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDetailsOpen(false)}
                  className="px-3.5 py-2 border border-slate-200 text-slate-600 hover:bg-slate-50 rounded-xl text-xs font-bold transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleRetryNow}
                  disabled={retrying || status.isSyncing}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-xs font-extrabold shadow-md shadow-blue-600/20 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retrying || status.isSyncing ? 'animate-spin' : ''}`} />
                  <span>Retry now</span>
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

export default OnlineStatusBadge;
