import {
  AppData,
  OnlineAccount,
  ShopSettings,
  InventoryItem,
  SaleRecord,
  KhataCustomer,
  KhataTransaction,
  ExpenseItem,
  ActivityLog,
  SupplierPurchase,
  SalesReturnRecord,
  PurchaseLedgerEntry,
  ImeiRecord,
  StockAdjustment,
  UserAccount,
  TabPreferences,
  UserRole,
  PaymentMethod,
  DailyClosingRecord,
  DeletedTombstone,
  DeletedIdsMap,
  SyncCollectionKey,
  PendingWriteOp,
  DailyBackupSnapshot,
  MobileVariant,
} from '../types';
import { sortKhataHistoryNewestFirst } from './ledgerOrder';
import {
  canonicalizeUsedCategoriesData,
  cleanCategoryDisplayName,
  normalizeCategoryKey,
  isUsedAndroidCategory,
  resolveUsedCategoryName,
} from './imeiManager';
import {
  db,
  handleFirestoreError,
  OperationType,
  isQuotaError,
  isFirestoreInternalAssertionError,
  recoverCorruptedFirestoreInstance,
  subscribeFirestoreReset,
  setQuotaExceededFlag,
  getQuotaExceededFlag,
  ensureAnonymousAuth,
  subscribeQuotaState,
  subscribeCloudError,
  getLastCloudError,
  getLastCloudErrorAt,
  setLastCloudError,
  recordCloudWrite,
  recordCloudRead,
  getDailyCloudUsage,
  DailyCloudUsage,
} from './firebase';
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  getDocsFromServer,
  writeBatch,
  query,
  orderBy,
  limit,
  where,
  onSnapshot,
  deleteField,
  getCountFromServer,
} from 'firebase/firestore';
import { generateEntityId } from './id';
import { compressDataUrlUnderLimit } from './imageCompressor';
import { openDB, IDBPDatabase } from 'idb';

export const STORES_COLLECTION = 'stores';
export const LEGACY_FIRESTORE_COLLECTION = 'pos_data';
export const DEFAULT_STORE_ID = 'main_store';

export const FIRESTORE_COLLECTION = STORES_COLLECTION;
export const FIRESTORE_DOCUMENT_ID = DEFAULT_STORE_ID;

export const SUB_COLLECTIONS = {
  SALES: 'sales',
  INVENTORY: 'inventory',
  KHATA: 'khata',
  EXPENSES: 'expenses',
  ACTIVITIES: 'activities',
  USERS: 'users',
  PURCHASES: 'purchases',
  DAILY_CLOSINGS: 'daily_closings',
  SALES_RETURNS: 'sales_returns',
  STOCK_ADJUSTMENTS: 'stock_adjustments',
  PURCHASES_LEDGER: 'purchases_ledger',
  IMEI_RECORDS: 'imei_records',
  MEDIA: 'media',
} as const;

export const STORAGE_KEY = 'MOBILE_POS_PRO_DATA_V10';
export const LEGACY_STORAGE_KEYS = [
  'MOBILE_POS_PRO_DATA_V9',
  'MOBILE_POS_PRO_DATA_V8',
  'MOBILE_POS_PRO_DATA_V7',
  'MOBILE_POS_PRO_DATA_V6',
  'MOBILE_POS_PRO_DATA_V5',
];

const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const MAX_DAILY_BACKUPS = 7;

let currentActiveStoreId: string = DEFAULT_STORE_ID;

export function setActiveStoreId(storeId?: string | null): void {
  if (storeId && storeId.trim()) {
    currentActiveStoreId = storeId.trim();
  }
}

export function getActiveStoreId(): string {
  return currentActiveStoreId;
}

export function getLocalStorageKey(storeId?: string): string {
  const sid = storeId || currentActiveStoreId || DEFAULT_STORE_ID;
  return `MOBILE_POS_STORE_${sid}_V10`;
}

export const SYNC_BASELINE_PREFIX = 'MOBILE_POS_CLOUD_SYNC_CURSOR_';
export const MIGRATION_DONE_PREFIX = 'MOBILE_POS_MIGRATION_DONE_';
export const MEDIA_HASH_CACHE_PREFIX = 'MOBILE_POS_UPLOADED_MEDIA_HASHES_';
export const MEDIA_OFFLOAD_DONE_PREFIX = 'MOBILE_POS_MEDIA_OFFLOADED_V1_';
export const PARITY_V2_DONE_PREFIX = 'MOBILE_POS_PARITY_REPAIR_V2_';
export const USERS_LAST_SYNC_STORAGE_KEY = 'MOBILE_POS_USERS_LAST_SYNC_AT';
const SYNC_CURSOR_OVERLAP_MS = 3 * 60 * 1000; // 3-minute overlap protects against device clock skew & boundary writes
const inFlightCloudSyncByStore = new Map<string, Promise<unknown>>();
const inFlightMediaFetchMap = new Map<string, Promise<string | null>>();

export function registerInFlightCloudSync(storeId: string, promise: Promise<unknown>): void {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  inFlightCloudSyncByStore.set(sid, promise);
}

export function unregisterInFlightCloudSync(storeId: string, promise: Promise<unknown>): void {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  if (inFlightCloudSyncByStore.get(sid) === promise) {
    inFlightCloudSyncByStore.delete(sid);
  }
}

export function getInFlightCloudSync(storeId: string): Promise<unknown> | undefined {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  return inFlightCloudSyncByStore.get(sid);
}
let inFlightBrandLogosFetch: Promise<{
  logo?: string;
  shopLogo?: string;
  invoiceLogo?: string;
  loginPageLogo?: string;
  brandLogosHash?: string;
} | null> | null = null;

function getSyncMetaIdbKey(storeId: string): string {
  return `__sync_meta_${storeId}`;
}

export function getStoreSyncBaselineIso(storeId?: string): string | null {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  try {
    const val = localStorage.getItem(`${SYNC_BASELINE_PREFIX}${sid}`);
    const ms = val ? parseTimeMs(val) : 0;
    if (ms <= 0) return null;
    // Self-heal if a skewed clock previously pushed cursor into the future
    if (ms > Date.now() + 60_000) {
      return new Date(Math.max(0, Date.now() - 5 * 60 * 1000)).toISOString();
    }
    return val;
  } catch {
    return null;
  }
}

export function setStoreSyncBaselineIso(storeId?: string, iso?: string): void {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const rawMs = iso ? parseTimeMs(iso) : 0;
  const maxAllowedMs = Date.now() + 5_000;
  const clampedMs = rawMs > 0 ? Math.min(rawMs, maxAllowedMs) : Date.now();
  const nextIso = new Date(clampedMs).toISOString();
  try {
    const existingRaw = localStorage.getItem(`${SYNC_BASELINE_PREFIX}${sid}`);
    const existingMs = existingRaw ? parseTimeMs(existingRaw) : 0;
    // Keep cursor monotonic unless existing cursor was corrupted into the future
    if (existingMs > 0 && existingMs <= Date.now() + 10_000 && existingMs > clampedMs) {
      return;
    }
    localStorage.setItem(`${SYNC_BASELINE_PREFIX}${sid}`, nextIso);
  } catch {
    // ignore
  }
  getIDB()
    .then(idb =>
      idb.put(IDB_STORE_NAME, {
        storeId: getSyncMetaIdbKey(sid),
        syncCursorIso: nextIso,
        updatedAt: new Date().toISOString(),
      })
    )
    .catch(() => {});
}

export function touchStoreSyncBaselineNow(storeId?: string): void {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const safeNowIso = new Date(Math.max(0, Date.now() - 2_000)).toISOString();
  setStoreSyncBaselineIso(sid, safeNowIso);
}

export async function hydrateSyncBaselineFromIDB(storeId?: string): Promise<string | null> {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const existing = getStoreSyncBaselineIso(sid);
  if (existing) return existing;
  try {
    const idb = await getIDB();
    const rec = (await idb.get(IDB_STORE_NAME, getSyncMetaIdbKey(sid))) as
      | { syncCursorIso?: string }
      | undefined;
    if (rec?.syncCursorIso && parseTimeMs(rec.syncCursorIso) > 0) {
      const clampedMs = Math.min(parseTimeMs(rec.syncCursorIso), Date.now() + 5_000);
      const safeIso = new Date(clampedMs).toISOString();
      try {
        localStorage.setItem(`${SYNC_BASELINE_PREFIX}${sid}`, safeIso);
      } catch {
        // ignore
      }
      return safeIso;
    }
  } catch {
    // ignore
  }
  return null;
}

export function deriveCursorFromLocalData(data?: Partial<AppData> | null): string | null {
  if (!data) return null;
  // Never derive cloud cursor from data.lastModified (which is updated on local-only UI/storage writes)
  let maxMs = 0;
  const scanArr = (arr: any[] | undefined, fn: (x: any) => string | undefined) => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i++) {
      const ms = parseTimeMs(fn(arr[i]));
      if (ms > maxMs) maxMs = ms;
    }
  };
  scanArr(data.sales, s => s?.updatedAt || s?.date);
  scanArr(data.inventory, it => it?.updatedAt || it?.createdAt);
  scanArr(data.khata, k => k?.updatedAt || k?.lastUpdated);
  scanArr(data.expenses, e => e?.updatedAt || e?.date);
  scanArr(data.supplierPurchases, p => p?.updatedAt || p?.date);
  scanArr(data.dailyClosings, d => d?.updatedAt || d?.createdAt);
  scanArr(data.salesReturns, r => r?.updatedAt || r?.returnDate);
  scanArr(data.stockAdjustments, a => a?.updatedAt || a?.adjustedAt);
  scanArr(data.purchasesLedger, l => l?.updatedAt || l?.date);
  scanArr(data.imeiRecords, r => r?.updatedAt || r?.createdAt);

  if (maxMs > 0) {
    const clampedMs = Math.min(maxMs, Date.now());
    const safeFloorMs = Math.max(0, clampedMs - 5 * 60 * 1000);
    return new Date(safeFloorMs).toISOString();
  }
  return null;
}

export function clearStoreSyncBaseline(storeId?: string): void {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  try {
    localStorage.removeItem(`${SYNC_BASELINE_PREFIX}${sid}`);
  } catch {
    // ignore
  }
  getIDB()
    .then(idb => idb.delete(IDB_STORE_NAME, getSyncMetaIdbKey(sid)))
    .catch(() => {});
}

function getDeltaCursorIso(storeId: string, overlapMs = SYNC_CURSOR_OVERLAP_MS): string | null {
  const baseline = getStoreSyncBaselineIso(storeId);
  if (!baseline) return null;
  const ms = parseTimeMs(baseline);
  if (ms <= 0) return null;
  return new Date(Math.max(0, ms - overlapMs)).toISOString();
}

export const SESSION_STORAGE_KEY = 'MOBILE_POS_ACTIVE_USER_SESSION';
export const TAB_SESSION_STORAGE_KEY = 'MOBILE_POS_TAB_USER_SESSION';
export const ADMIN_SESSION_DURATION_MS = 6 * 60 * 60 * 1000; // 6 hours
export const SALESMAN_SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // 1 day (24 hours)

export interface StoredSessionRecord {
  user: UserAccount;
  role: UserRole;
  issuedAt: number;
  expiresAt: number;
}

export function getSessionDurationMsForRole(role?: UserRole): number {
  return role === 'salesman' ? SALESMAN_SESSION_DURATION_MS : ADMIN_SESSION_DURATION_MS;
}

export function saveCurrentSession(user?: UserAccount | null, persistAcrossRestarts: boolean = true): void {
  try {
    if (user) {
      const now = Date.now();
      const role: UserRole = user.role === 'salesman' ? 'salesman' : 'admin';
      const record: StoredSessionRecord = {
        user,
        role,
        issuedAt: now,
        expiresAt: now + getSessionDurationMsForRole(role),
      };
      const serialized = JSON.stringify(record);
      if (persistAcrossRestarts || role === 'admin') {
        localStorage.setItem(SESSION_STORAGE_KEY, serialized);
      } else {
        localStorage.removeItem(SESSION_STORAGE_KEY);
      }
      try {
        sessionStorage.setItem(TAB_SESSION_STORAGE_KEY, serialized);
      } catch {
        // ignore sessionStorage quota errors
      }
      setActiveStoreId(DEFAULT_STORE_ID);
    } else {
      clearCurrentSession();
    }
  } catch (e) {
    console.warn('Session save warning:', e);
  }
}

export function getSavedSessionRecord(): StoredSessionRecord | null {
  try {
    const raw =
      localStorage.getItem(SESSION_STORAGE_KEY) ||
      (() => {
        try {
          return sessionStorage.getItem(TAB_SESSION_STORAGE_KEY);
        } catch {
          return null;
        }
      })();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.user &&
      parsed.user.id &&
      parsed.user.email &&
      typeof parsed.expiresAt === 'number' &&
      Number.isFinite(parsed.expiresAt)
    ) {
      const role: UserRole =
        parsed.role === 'salesman' || parsed.user?.role === 'salesman' ? 'salesman' : 'admin';
      const effectiveExpiresAt =
        typeof parsed.issuedAt === 'number' && Number.isFinite(parsed.issuedAt)
          ? parsed.issuedAt + getSessionDurationMsForRole(role)
          : parsed.expiresAt;
      if (Date.now() >= effectiveExpiresAt) {
        clearCurrentSession();
        return null;
      }
      return {
        ...(parsed as StoredSessionRecord),
        role,
        expiresAt: effectiveExpiresAt,
      };
    }
    // Legacy unstamped session records are cleared so role-based timeout is enforced strictly
    clearCurrentSession();
  } catch {
    // ignore
  }
  return null;
}

export function getSavedSessionUser(): UserAccount | null {
  return getSavedSessionRecord()?.user || null;
}

export function getSessionExpirationTimestamp(): number | null {
  return getSavedSessionRecord()?.expiresAt ?? null;
}

export function getSessionRemainingMs(): number {
  const expiresAt = getSessionExpirationTimestamp();
  if (!expiresAt) return 0;
  return Math.max(0, expiresAt - Date.now());
}

export function clearCurrentSession(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    try {
      sessionStorage.removeItem(TAB_SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
  } catch {
    // ignore
  }
}

export const defaultSettings: ShopSettings = {
  shopName: 'FMZ Friends Mobile Zone',
  tagline: 'Smart Mobile Sales & Inventory Management',
  address: 'Main Commercial Market, Suite #12',
  phone: '0300-0000000',
  currency: 'Rs.',
  receiptFooter: 'Thank you for your business! Warranty claims require original receipt and undamaged warranty sticker.',
  theme: 'blue-white',
  shopLogo: '/assets/aistudio/Gemini_Generated_Image_5gj5px5gj5px5gj5_cc4a2a95.png',
  invoiceLogo: '/assets/aistudio/Gemini_Generated_Image_5gj5px5gj5px5gj5_cc4a2a95.png',
  loginPageName: 'FMZ Friends Mobile Zone',
  loginPageLogo: '/assets/aistudio/Gemini_Generated_Image_5gj5px5gj5px5gj5_cc4a2a95.png',
};

export const defaultCategories: string[] = ['Android Phone', 'Keypad Phone'];

export function normalizeCategoriesList(rawCategories: unknown): string[] {
  if (!Array.isArray(rawCategories)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  const rawCleaned = rawCategories
    .map(raw => cleanCategoryDisplayName(String(raw ?? '')))
    .filter(Boolean);
  const canonicalUsed = rawCleaned.some(c => isUsedAndroidCategory(c))
    ? resolveUsedCategoryName(rawCleaned, 'USED ANDROID')
    : null;
  for (const trimmed of rawCleaned) {
    const resolved = canonicalUsed && isUsedAndroidCategory(trimmed) ? canonicalUsed : trimmed;
    const key = normalizeCategoryKey(resolved);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

export function cleanCategories(rawCategories: unknown): string[] {
  if (!Array.isArray(rawCategories)) {
    return [...defaultCategories];
  }
  return normalizeCategoriesList(rawCategories);
}

export const defaultExpenseCategories: string[] = [
  'Shop Rent',
  'Electricity & Utility Bills',
  'Staff Salaries & Wages',
  'Refreshments & Tea',
  'Cargo & Freight Charges',
  'Packaging & Stationery',
  'Shop Maintenance & Repairs',
  'Marketing & Advertising',
  'Miscellaneous & Taxes',
];

export const defaultOnlineAccounts: OnlineAccount[] = [
  { id: 'OA-1', name: 'Digital Wallet 1', accountNumber: '0300-0000000', accountTitle: 'Main Account', bankType: 'JazzCash' },
  { id: 'OA-2', name: 'Digital Wallet 2', accountNumber: '0345-0000000', accountTitle: 'Business Account', bankType: 'Easypaisa' },
  { id: 'OA-3', name: 'Commercial Bank', accountNumber: '0000-0000000000', accountTitle: 'Shop Current Account', bankType: 'Meezan Bank' },
];

export const CURRENT_BACKUP_VERSION = 2;

export const initialCleanData: AppData = {
  backupVersion: CURRENT_BACKUP_VERSION,
  lastModified: new Date().toISOString(),
  inventory: [],
  khata: [],
  expenses: [],
  sales: [],
  salesReturns: [],
  purchasesLedger: [],
  supplierPurchases: [],
  settings: defaultSettings,
  categories: [],
  expenseCategories: defaultExpenseCategories,
  activities: [],
  onlineAccounts: defaultOnlineAccounts,
  dailyClosings: [],
  imeiRecords: [],
  stockAdjustments: [],
  tabPreferences: {},
  currentRole: 'admin',
  users: [],
  currentUser: undefined,
  deletedIds: {},
  deletedInventoryIds: [],
};

export const sampleSeedData: AppData = initialCleanData;

// ==================== TOMBSTONE HELPERS ====================

const ALL_TOMBSTONE_KEYS: SyncCollectionKey[] = [
  'sales',
  'inventory',
  'khata',
  'expenses',
  'supplierPurchases',
  'purchasesLedger',
  'imeiRecords',
  'salesReturns',
  'stockAdjustments',
  'dailyClosings',
  'activities',
];

export function parseTimeMs(val?: string): number {
  if (!val) return 0;
  const t = Date.parse(val);
  return Number.isFinite(t) ? t : 0;
}

export function pruneTombstones(list?: DeletedTombstone[]): DeletedTombstone[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const cutoff = Date.now() - TOMBSTONE_RETENTION_MS;
  const map = new Map<string, string>();
  for (const entry of list) {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) continue;
    const ts = parseTimeMs(entry.deletedAt);
    if (ts > 0 && ts < cutoff) continue; // prune > 90 days
    const existing = map.get(entry.id);
    const deletedAt = entry.deletedAt || new Date().toISOString();
    if (!existing || parseTimeMs(deletedAt) >= parseTimeMs(existing)) {
      map.set(entry.id, deletedAt);
    }
  }
  return Array.from(map.entries()).map(([id, deletedAt]) => ({ id, deletedAt }));
}

export function normalizeDeletedIds(
  source?: Partial<AppData> | null
): DeletedIdsMap {
  const base: DeletedIdsMap = {};
  const raw = source?.deletedIds || {};
  for (const key of ALL_TOMBSTONE_KEYS) {
    const arr = Array.isArray(raw[key]) ? raw[key] : [];
    const pruned = pruneTombstones(arr);
    if (pruned.length > 0) {
      base[key] = pruned;
    }
  }

  // Normalize legacy string arrays into tombstones
  const legacyMappings: Array<{ legacy?: string[]; target: SyncCollectionKey }> = [
    { legacy: source?.deletedInventoryIds, target: 'inventory' },
    { legacy: source?.deletedSalesIds, target: 'sales' },
    { legacy: source?.deletedKhataIds, target: 'khata' },
    { legacy: source?.deletedExpensesIds, target: 'expenses' },
    { legacy: source?.deletedPurchasesIds, target: 'supplierPurchases' },
  ];

  const fallbackLegacyDeletedAt =
    source?.lastModified && parseTimeMs(source.lastModified) > 0
      ? source.lastModified
      : new Date().toISOString();

  for (const { legacy, target } of legacyMappings) {
    if (!Array.isArray(legacy) || legacy.length === 0) continue;
    const existing = base[target] || [];
    const map = new Map(existing.map(t => [t.id, t.deletedAt]));
    for (const id of legacy) {
      if (typeof id === 'string' && id.trim() && !map.has(id)) {
        map.set(id, fallbackLegacyDeletedAt);
      }
    }
    const merged = pruneTombstones(
      Array.from(map.entries()).map(([id, deletedAt]) => ({ id, deletedAt }))
    );
    if (merged.length > 0) {
      base[target] = merged;
    }
  }

  return base;
}

export function mergeDeletedIds(
  localData?: Partial<AppData> | null,
  remoteData?: Partial<AppData> | null
): { deletedIds: DeletedIdsMap; deletedInventoryIds: string[] } {
  const normLocal = normalizeDeletedIds(localData);
  const normRemote = normalizeDeletedIds(remoteData);
  const result: DeletedIdsMap = {};

  for (const key of ALL_TOMBSTONE_KEYS) {
    const combined = [...(normLocal[key] || []), ...(normRemote[key] || [])];
    const pruned = pruneTombstones(combined);
    if (pruned.length > 0) {
      result[key] = pruned;
    }
  }

  return {
    deletedIds: result,
    deletedInventoryIds: (result.inventory || []).map(t => t.id),
  };
}

export function addTombstonesToMap(
  current: DeletedIdsMap | undefined,
  collectionKey: SyncCollectionKey,
  ids: string[],
  legacyInventoryIds?: string[]
): { deletedIds: DeletedIdsMap; deletedInventoryIds: string[] } {
  const normalized = normalizeDeletedIds({
    deletedIds: current,
    deletedInventoryIds: legacyInventoryIds,
  });
  const now = new Date().toISOString();
  const existingList = normalized[collectionKey] || [];
  const map = new Map(existingList.map(t => [t.id, t.deletedAt]));
  for (const id of ids) {
    if (id && id.trim()) {
      map.set(id.trim(), now);
    }
  }
  normalized[collectionKey] = pruneTombstones(
    Array.from(map.entries()).map(([id, deletedAt]) => ({ id, deletedAt }))
  );

  return {
    deletedIds: normalized,
    deletedInventoryIds: (normalized.inventory || []).map(t => t.id),
  };
}

export function removeTombstoneFromMap(
  current: DeletedIdsMap | undefined,
  collectionKey: SyncCollectionKey,
  id: string,
  legacyInventoryIds?: string[]
): { deletedIds: DeletedIdsMap; deletedInventoryIds: string[] } {
  const normalized = normalizeDeletedIds({
    deletedIds: current,
    deletedInventoryIds: legacyInventoryIds,
  });
  if (normalized[collectionKey]) {
    normalized[collectionKey] = normalized[collectionKey]!.filter(t => t.id !== id);
  }
  return {
    deletedIds: normalized,
    deletedInventoryIds: (normalized.inventory || []).map(t => t.id),
  };
}

export function isItemTombstoned(
  id: string | undefined,
  itemUpdatedAt: string | undefined,
  tombstones?: DeletedTombstone[]
): boolean {
  if (!id || !Array.isArray(tombstones) || tombstones.length === 0) return false;
  const match = tombstones.find(t => t.id === id);
  if (!match) return false;
  const itemMs = parseTimeMs(itemUpdatedAt);
  const delMs = parseTimeMs(match.deletedAt);
  // Only resurrect if item was explicitly updated/re-created strictly AFTER deletion
  if (itemMs > 0 && delMs > 0 && itemMs > delMs) {
    return false;
  }
  return true;
}

// ==================== JSON DOWNLOAD & AUTOMATIC BACKUPS ====================

export function downloadJsonBackup(data: AppData, filenamePrefix = 'mobile_pos_pro_backup_'): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const exportPayload: AppData = {
      ...data,
      backupVersion: CURRENT_BACKUP_VERSION,
      lastModified: new Date().toISOString(),
    };
    const jsonStr = JSON.stringify(exportPayload, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `${filenamePrefix}${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.warn('Automatic JSON backup download notice:', err);
  }
}

export interface BackupValidationResult {
  valid: boolean;
  error?: string;
  warnings?: string[];
  data?: AppData;
  summary?: {
    inventoryCount: number;
    salesCount: number;
    khataCount: number;
    expensesCount: number;
    purchasesCount: number;
    returnsCount: number;
    backupVersion: number;
  };
}

export function validateBackupData(parsed: unknown): BackupValidationResult {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      error: 'Backup file does not contain a valid JSON object structure.',
    };
  }

  const raw = parsed as Record<string, unknown>;
  const warnings: string[] = [];

  const version = typeof raw.backupVersion === 'number' ? raw.backupVersion : 1;
  if (version > CURRENT_BACKUP_VERSION) {
    return {
      valid: false,
      error: `Incompatible backup version (${version}). This version of MobilePOS supports backup versions up to ${CURRENT_BACKUP_VERSION}. Please update the application.`,
    };
  }

  const rawInventory = Array.isArray(raw.inventory) ? (raw.inventory as Record<string, unknown>[]) : [];
  const rawSales = Array.isArray(raw.sales) ? (raw.sales as Record<string, unknown>[]) : [];
  const rawKhata = Array.isArray(raw.khata) ? (raw.khata as Record<string, unknown>[]) : [];
  const rawSettings = raw.settings && typeof raw.settings === 'object' ? (raw.settings as Partial<ShopSettings>) : {};

  const mergedSettings: ShopSettings = {
    ...defaultSettings,
    ...rawSettings,
    shopName: rawSettings.shopName || defaultSettings.shopName,
    currency: rawSettings.currency || defaultSettings.currency,
  };

  const normalizedTombstones = normalizeDeletedIds(raw as Partial<AppData>);

  const sanitizedData: AppData = {
    backupVersion: CURRENT_BACKUP_VERSION,
    lastModified: typeof raw.lastModified === 'string' ? raw.lastModified : new Date().toISOString(),
    migrationDone: typeof raw.migrationDone === 'boolean' ? raw.migrationDone : undefined,
    settingsUpdatedAt: typeof raw.settingsUpdatedAt === 'string' ? raw.settingsUpdatedAt : undefined,
    categoriesUpdatedAt: typeof raw.categoriesUpdatedAt === 'string' ? raw.categoriesUpdatedAt : undefined,
    expenseCategoriesUpdatedAt: typeof raw.expenseCategoriesUpdatedAt === 'string' ? raw.expenseCategoriesUpdatedAt : undefined,
    onlineAccountsUpdatedAt: typeof raw.onlineAccountsUpdatedAt === 'string' ? raw.onlineAccountsUpdatedAt : undefined,
    tabPreferencesUpdatedAt: typeof raw.tabPreferencesUpdatedAt === 'string' ? raw.tabPreferencesUpdatedAt : undefined,
    usersUpdatedAt: typeof raw.usersUpdatedAt === 'string' ? raw.usersUpdatedAt : undefined,
    inventory: rawInventory.map((item, idx) => ({
      id: typeof item.id === 'string' ? item.id : generateEntityId('STK'),
      name: String(item.name || 'Unnamed Product'),
      category: String(item.category || defaultCategories[0]),
      costPrice: Number(item.costPrice) || 0,
      salePrice: Number(item.salePrice) || 0,
      wholesalePrice: typeof item.wholesalePrice === 'number' ? item.wholesalePrice : undefined,
      boxSize: typeof item.boxSize === 'number' ? item.boxSize : undefined,
      qty: Number(item.qty) || 0,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(Date.now() + idx).toISOString(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
      barcode: typeof item.barcode === 'string' ? item.barcode : undefined,
      imei: typeof item.imei === 'string' ? item.imei : undefined,
      imeis: Array.isArray(item.imeis) ? (item.imeis.filter(i => typeof i === 'string') as string[]) : undefined,
      status: item.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
      image: typeof item.image === 'string' ? item.image : undefined,
      imageMediaId: typeof item.imageMediaId === 'string' ? item.imageMediaId : undefined,
      imageHash: typeof item.imageHash === 'string' ? item.imageHash : undefined,
      ram: typeof item.ram === 'string' ? item.ram : undefined,
      storage: typeof item.storage === 'string' ? item.storage : undefined,
      color: typeof item.color === 'string' ? item.color : undefined,
      note: typeof item.note === 'string' ? item.note : undefined,
      condition: typeof item.condition === 'string' ? item.condition : undefined,
      purchasedFrom: typeof item.purchasedFrom === 'string' ? item.purchasedFrom : undefined,
      purchasedPhone: typeof item.purchasedPhone === 'string' ? item.purchasedPhone : undefined,
      purchasedCustomerImage: typeof item.purchasedCustomerImage === 'string' ? item.purchasedCustomerImage : undefined,
      purchasedCustomerImageMediaId: typeof item.purchasedCustomerImageMediaId === 'string' ? item.purchasedCustomerImageMediaId : undefined,
      purchasedCustomerImageHash: typeof item.purchasedCustomerImageHash === 'string' ? item.purchasedCustomerImageHash : undefined,
      purchasedCnic: typeof item.purchasedCnic === 'string' ? item.purchasedCnic : undefined,
      variants: Array.isArray(item.variants) ? (item.variants as any) : undefined,
      usedPurchaseHistory: Array.isArray(item.usedPurchaseHistory) ? (item.usedPurchaseHistory as any) : undefined,
    })),
    khata: rawKhata.map((cust) => ({
      id: typeof cust.id === 'string' ? cust.id : generateEntityId('KHT'),
      name: String(cust.name || 'Unnamed Customer'),
      phone: String(cust.phone || ''),
      phone2: typeof cust.phone2 === 'string' ? cust.phone2 : undefined,
      address: typeof cust.address === 'string' ? cust.address : undefined,
      lat: typeof cust.lat === 'number' ? cust.lat : undefined,
      lng: typeof cust.lng === 'number' ? cust.lng : undefined,
      placeId: typeof cust.placeId === 'string' ? cust.placeId : undefined,
      mapUrl: typeof cust.mapUrl === 'string' ? cust.mapUrl : undefined,
      image: typeof cust.image === 'string' ? cust.image : undefined,
      imageMediaId: typeof cust.imageMediaId === 'string' ? cust.imageMediaId : undefined,
      imageHash: typeof cust.imageHash === 'string' ? cust.imageHash : undefined,
      customerType: cust.customerType as KhataCustomer['customerType'],
      shopName: typeof cust.shopName === 'string' ? cust.shopName : undefined,
      city: typeof cust.city === 'string' ? cust.city : undefined,
      ntnNumber: typeof cust.ntnNumber === 'string' ? cust.ntnNumber : undefined,
      cnic: typeof cust.cnic === 'string' ? cust.cnic : undefined,
      creditLimit: typeof cust.creditLimit === 'number' ? cust.creditLimit : undefined,
      dueDate: typeof cust.dueDate === 'string' ? cust.dueDate : undefined,
      guarantorName: typeof cust.guarantorName === 'string' ? cust.guarantorName : undefined,
      guarantorPhone: typeof cust.guarantorPhone === 'string' ? cust.guarantorPhone : undefined,
      notes: typeof cust.notes === 'string' ? cust.notes : undefined,
      balance: Number(cust.balance) || 0,
      lastUpdated: typeof cust.lastUpdated === 'string' ? cust.lastUpdated : new Date().toISOString(),
      updatedAt: typeof cust.updatedAt === 'string' ? cust.updatedAt : undefined,
      history: Array.isArray(cust.history) ? cust.history : [],
    })),
    expenses: (Array.isArray(raw.expenses) ? (raw.expenses as Record<string, unknown>[]) : []).map((exp) => ({
      id: typeof exp.id === 'string' ? exp.id : generateEntityId('EXP'),
      description: String(exp.description || 'Expense'),
      category: String(exp.category || defaultExpenseCategories[0]),
      amount: Number(exp.amount) || 0,
      date: typeof exp.date === 'string' ? exp.date : new Date().toISOString(),
      paymentMethod: typeof exp.paymentMethod === 'string' ? exp.paymentMethod : 'Cash',
      image: typeof exp.image === 'string' ? exp.image : undefined,
      imageMediaId: typeof exp.imageMediaId === 'string' ? exp.imageMediaId : undefined,
      imageHash: typeof exp.imageHash === 'string' ? exp.imageHash : undefined,
      accountId: typeof exp.accountId === 'string' ? exp.accountId : undefined,
      updatedAt: typeof exp.updatedAt === 'string' ? exp.updatedAt : undefined,
    })),
    sales: rawSales.map((s) => ({
      invNo: String(s.invNo || generateEntityId('INV')),
      custName: String(s.custName || 'Walk-in Customer'),
      custPhone: typeof s.custPhone === 'string' ? s.custPhone : undefined,
      invoiceType: s.invoiceType === 'credit' ? 'credit' : 'cash',
      saleMode: s.saleMode === 'wholesale' ? 'wholesale' : s.saleMode === 'retail' ? 'retail' : undefined,
      retailerShopName: typeof s.retailerShopName === 'string' ? s.retailerShopName : undefined,
      retailerCity: typeof s.retailerCity === 'string' ? s.retailerCity : undefined,
      retailerNtn: typeof s.retailerNtn === 'string' ? s.retailerNtn : undefined,
      wholesaleSavings: typeof s.wholesaleSavings === 'number' ? s.wholesaleSavings : undefined,
      amountPaid: typeof s.amountPaid === 'number' ? s.amountPaid : undefined,
      amountDue: typeof s.amountDue === 'number' ? s.amountDue : undefined,
      khataCustomerId: typeof s.khataCustomerId === 'string' ? s.khataCustomerId : undefined,
      items: Array.isArray(s.items) ? s.items : [],
      subtotal: Number(s.subtotal) || 0,
      discount: Number(s.discount) || 0,
      grandTotal: Number(s.grandTotal) || 0,
      totalCost: Number(s.totalCost) || 0,
      netProfit: Number(s.netProfit) || 0,
      paymentMethod: typeof s.paymentMethod === 'string' ? (s.paymentMethod as PaymentMethod) : 'Cash',
      accountId: typeof s.accountId === 'string' ? s.accountId : undefined,
      date: typeof s.date === 'string' ? s.date : new Date().toISOString(),
      returnStatus: s.returnStatus === 'FULL' || s.returnStatus === 'PARTIAL' ? s.returnStatus : 'NONE',
      totalRefunded: typeof s.totalRefunded === 'number' ? s.totalRefunded : 0,
      status: s.status === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED',
      notes: typeof s.notes === 'string' ? s.notes : undefined,
      updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
    })),
    salesReturns: Array.isArray(raw.salesReturns) ? (raw.salesReturns as SalesReturnRecord[]) : [],
    purchasesLedger: Array.isArray(raw.purchasesLedger) ? (raw.purchasesLedger as PurchaseLedgerEntry[]) : [],
    supplierPurchases: Array.isArray(raw.supplierPurchases) ? (raw.supplierPurchases as SupplierPurchase[]) : [],
    settings: mergedSettings,
    categories: Array.isArray(raw.categories) ? normalizeCategoriesList(raw.categories) : defaultCategories,
    expenseCategories: Array.isArray(raw.expenseCategories) ? (raw.expenseCategories as string[]) : defaultExpenseCategories,
    activities: Array.isArray(raw.activities) ? (raw.activities as ActivityLog[]) : [],
    dailyClosings: Array.isArray(raw.dailyClosings) ? raw.dailyClosings : [],
    onlineAccounts: Array.isArray(raw.onlineAccounts) ? (raw.onlineAccounts as OnlineAccount[]) : defaultOnlineAccounts,
    imeiRecords: Array.isArray(raw.imeiRecords) ? (raw.imeiRecords as ImeiRecord[]) : [],
    stockAdjustments: Array.isArray(raw.stockAdjustments) ? (raw.stockAdjustments as StockAdjustment[]) : [],
    tabPreferences: raw.tabPreferences && typeof raw.tabPreferences === 'object' ? (raw.tabPreferences as TabPreferences) : {},
    currentRole: raw.currentRole === 'salesman' ? 'salesman' : 'admin',
    users: Array.isArray(raw.users) ? (raw.users as UserAccount[]) : [],
    currentUser: raw.currentUser && typeof raw.currentUser === 'object' ? (raw.currentUser as UserAccount) : undefined,
    deletedIds: normalizedTombstones,
    deletedInventoryIds: (normalizedTombstones.inventory || []).map(t => t.id),
  };

  const canonicalizedBackup = canonicalizeUsedCategoriesData(sanitizedData).nextData;

  return {
    valid: true,
    warnings: warnings.length > 0 ? warnings : undefined,
    data: canonicalizedBackup,
    summary: {
      inventoryCount: canonicalizedBackup.inventory.length,
      salesCount: canonicalizedBackup.sales.length,
      khataCount: canonicalizedBackup.khata.length,
      expensesCount: canonicalizedBackup.expenses.length,
      purchasesCount: (canonicalizedBackup.supplierPurchases || []).length,
      returnsCount: (canonicalizedBackup.salesReturns || []).length,
      backupVersion: version,
    },
  };
}

export function sanitizeForFirestore<T>(obj: T): unknown {
  if (obj === undefined) return null;
  if (obj === null) return null;
  if (typeof obj === 'number') {
    return Number.isFinite(obj) ? obj : 0;
  }
  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForFirestore(item));
  }
  if (typeof obj === 'object') {
    const res: Record<string, unknown> = {};
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      const val = (obj as Record<string, unknown>)[key];
      if (val !== undefined && typeof val !== 'function' && typeof val !== 'symbol') {
        res[key] = sanitizeForFirestore(val);
      }
    }
    return res;
  }
  return obj;
}

export function toValidFirestoreDocId(rawId: string | undefined, fallbackPrefix = 'DOC'): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    return generateEntityId(fallbackPrefix);
  }
  return cleaned.slice(0, 128);
}

// ==================== INDEXEDDB + PENDING WRITES QUEUE + DAILY BACKUPS ====================

export const IDB_NAME = 'FMZ_POS_LOCAL_DATABASE';
export const IDB_STORE_NAME = 'store_data';
export const IDB_PENDING_WRITES_STORE = 'pending_writes';
export const IDB_BACKUPS_STORE = 'backups';
export const IDB_MEDIA_CACHE_STORE = 'media_cache';
export const IDB_MIGRATION_META_STORE = 'migration_meta';
export const IDB_VERSION = 4;

let dbPromise: Promise<IDBPDatabase> | null = null;

export function getIDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(IDB_NAME, IDB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(IDB_STORE_NAME)) {
          database.createObjectStore(IDB_STORE_NAME, { keyPath: 'storeId' });
        }
        if (!database.objectStoreNames.contains(IDB_PENDING_WRITES_STORE)) {
          database.createObjectStore(IDB_PENDING_WRITES_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(IDB_BACKUPS_STORE)) {
          database.createObjectStore(IDB_BACKUPS_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(IDB_MEDIA_CACHE_STORE)) {
          database.createObjectStore(IDB_MEDIA_CACHE_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(IDB_MIGRATION_META_STORE)) {
          database.createObjectStore(IDB_MIGRATION_META_STORE, { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export type OfflineReasonCode =
  | 'online'
  | 'no_internet'
  | 'quota_exceeded'
  | 'auth_blocked'
  | 'cloud_error';

export interface SyncStatusSnapshot {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  pendingOps: PendingWriteOp[];
  lastError: string | null;
  lastErrorAt: string | null;
  isQuotaExceeded: boolean;
  offlineReason: OfflineReasonCode;
  dailyUsage: DailyCloudUsage;
  lastLocalSaveAt: string | null;
}

const syncStatusListeners: Array<(snap: SyncStatusSnapshot) => void> = [];
let currentPendingOps: PendingWriteOp[] = [];
let isQueueFlushing = false;
let lastLocalSaveAt: string | null = null;

export function isNeutralQueueNote(msg?: string | null): boolean {
  if (!msg) return true;
  const lower = msg.toLowerCase();
  return (
    lower.startsWith('device offline') ||
    lower.startsWith('offline or quota cooldown') ||
    lower.startsWith('syncing sale to cloud') ||
    lower.startsWith('queued for cloud sync') ||
    lower.startsWith('recovered offline') ||
    lower.startsWith('daily cloud write quota exceeded') ||
    lower.startsWith('daily firestore free write quota exceeded') ||
    lower.startsWith('cloud parity sync queued: offline')
  );
}

export function getSyncStatusSnapshot(): SyncStatusSnapshot {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const isQuotaExceeded = getQuotaExceededFlag();
  const lastError = getLastCloudError();
  const queuedNonOfflineError = currentPendingOps.find(
    op => op.lastError && !isNeutralQueueNote(op.lastError)
  )?.lastError;
  const effectiveError = lastError || queuedNonOfflineError || null;

  let offlineReason: OfflineReasonCode = 'online';
  if (!isOnline) {
    offlineReason = 'no_internet';
  } else if (isQuotaExceeded) {
    offlineReason = 'quota_exceeded';
  } else if (
    effectiveError &&
    (effectiveError.includes('Anonymous Auth') ||
      effectiveError.includes('operation-not-allowed') ||
      effectiveError.includes('admin-restricted-operation'))
  ) {
    offlineReason = 'auth_blocked';
  } else if (effectiveError) {
    offlineReason = 'cloud_error';
  }

  return {
    isOnline,
    isSyncing: isQueueFlushing,
    pendingCount: currentPendingOps.length,
    pendingOps: currentPendingOps,
    lastError,
    lastErrorAt: getLastCloudErrorAt(),
    isQuotaExceeded,
    offlineReason,
    dailyUsage: getDailyCloudUsage(),
    lastLocalSaveAt,
  };
}

function notifySyncStatusListeners(): void {
  const snap = getSyncStatusSnapshot();
  syncStatusListeners.forEach(l => l(snap));
}

export function subscribeSyncStatus(listener: (snap: SyncStatusSnapshot) => void): () => void {
  syncStatusListeners.push(listener);
  listener(getSyncStatusSnapshot());
  return () => {
    const idx = syncStatusListeners.indexOf(listener);
    if (idx >= 0) syncStatusListeners.splice(idx, 1);
  };
}

const PENDING_SALES_FLAG_KEY = 'MOBILE_POS_HAS_PENDING_SALES';

function syncPendingSalesFlag(ops: PendingWriteOp[]): void {
  try {
    const hasSalePending = ops.some(op => op.path.includes(`/${SUB_COLLECTIONS.SALES}/`));
    if (hasSalePending) {
      localStorage.setItem(PENDING_SALES_FLAG_KEY, '1');
    } else {
      localStorage.removeItem(PENDING_SALES_FLAG_KEY);
    }
  } catch {
    // ignore
  }
}

export function hasPendingWriteForCollectionDoc(
  collectionKey: SyncCollectionKey,
  rawId?: string
): boolean {
  if (!rawId) return false;
  const subColMap: Record<SyncCollectionKey, string> = {
    inventory: SUB_COLLECTIONS.INVENTORY,
    sales: SUB_COLLECTIONS.SALES,
    khata: SUB_COLLECTIONS.KHATA,
    expenses: SUB_COLLECTIONS.EXPENSES,
    supplierPurchases: SUB_COLLECTIONS.PURCHASES,
    dailyClosings: SUB_COLLECTIONS.DAILY_CLOSINGS,
    salesReturns: SUB_COLLECTIONS.SALES_RETURNS,
    stockAdjustments: SUB_COLLECTIONS.STOCK_ADJUSTMENTS,
    purchasesLedger: SUB_COLLECTIONS.PURCHASES_LEDGER,
    imeiRecords: SUB_COLLECTIONS.IMEI_RECORDS,
    activities: SUB_COLLECTIONS.ACTIVITIES,
  };
  const prefixMap: Record<SyncCollectionKey, string> = {
    inventory: 'STK',
    sales: 'INV',
    khata: 'KHT',
    expenses: 'EXP',
    supplierPurchases: 'PUR',
    dailyClosings: 'DCL',
    salesReturns: 'RET',
    stockAdjustments: 'ADJ',
    purchasesLedger: 'PL',
    imeiRecords: 'IMEI',
    activities: 'ACT',
  };
  const subCol = subColMap[collectionKey];
  const safeId = toValidFirestoreDocId(rawId, prefixMap[collectionKey]);
  const suffix1 = `/${subCol}/${rawId}`;
  const suffix2 = `/${subCol}/${safeId}`;
  if (currentPendingOps.some(op => op.path.endsWith(suffix1) || op.path.endsWith(suffix2))) {
    return true;
  }
  if (collectionKey === 'sales') {
    const journal = readOfflineSaleJournal();
    return journal.sales.some(s => s.invNo === rawId || toValidFirestoreDocId(s.invNo, 'INV') === safeId);
  }
  return false;
}

export async function getPendingWrites(): Promise<PendingWriteOp[]> {
  try {
    const idb = await getIDB();
    const all = (await idb.getAll(IDB_PENDING_WRITES_STORE)) as PendingWriteOp[];
    all.sort((a, b) => parseTimeMs(a.createdAt) - parseTimeMs(b.createdAt));
    currentPendingOps = all;
    syncPendingSalesFlag(all);
    return all;
  } catch {
    return currentPendingOps;
  }
}

/**
 * Automatically filters & deduplicates `pending_writes` in IndexedDB:
 * - Collapses duplicate ops targeting the same Firestore path
 * - Removes malformed paths & stale/excess low-priority ACT-* audit logs (>48h or >25 queued)
 * - Removes redundant old business ops that are already synced into baseline state
 */
export async function pruneAndDeduplicatePendingWrites(currentData?: AppData): Promise<number> {
  try {
    const idb = await getIDB();
    const all = (await idb.getAll(IDB_PENDING_WRITES_STORE)) as PendingWriteOp[];
    if (!all || all.length === 0) return 0;

    const sorted = [...all].sort((a, b) => parseTimeMs(a.createdAt) - parseTimeMs(b.createdAt));
    const toDeleteIds = new Set<string>();
    const byPath = new Map<string, PendingWriteOp>();
    const updatedOps: PendingWriteOp[] = [];

    const nowMs = Date.now();
    const MAX_ACT_AGE_MS = 48 * 60 * 60 * 1000;
    const MAX_ACT_QUEUED = 25;

    // 1. Collapse duplicate paths & discard malformed paths
    for (const op of sorted) {
      const segments = String(op.path || '').split('/').filter(Boolean);
      const isValidRoot = segments.length === 2 && segments[0] === STORES_COLLECTION;
      const isValidSubDoc = segments.length === 4 && segments[0] === STORES_COLLECTION;
      if (!isValidRoot && !isValidSubDoc) {
        toDeleteIds.add(op.id);
        continue;
      }

      const existing = byPath.get(op.path);
      if (!existing) {
        byPath.set(op.path, op);
        continue;
      }

      if (op.op === 'delete') {
        toDeleteIds.add(existing.id);
        byPath.set(op.path, op);
      } else if (existing.op === 'set' && op.merge !== false && existing.data && op.data) {
        const mergedData: Record<string, unknown> = { ...existing.data, ...op.data };
        const prevTxs = Array.isArray(existing.data._pendingKhataTxs)
          ? (existing.data._pendingKhataTxs as KhataTransaction[])
          : [];
        const nextTxs = Array.isArray(op.data._pendingKhataTxs)
          ? (op.data._pendingKhataTxs as KhataTransaction[])
          : [];
        if (prevTxs.length > 0 || nextTxs.length > 0) {
          const txMap = new Map<string, KhataTransaction>();
          [...prevTxs, ...nextTxs].forEach(t => {
            if (t && t.id) txMap.set(t.id, t);
          });
          mergedData._pendingKhataTxs = sortKhataHistoryNewestFirst(Array.from(txMap.values()));
        }
        const mergedOp: PendingWriteOp = {
          ...op,
          data: mergedData,
          merge: true,
        };
        toDeleteIds.add(existing.id);
        byPath.set(op.path, mergedOp);
        updatedOps.push(mergedOp);
      } else {
        toDeleteIds.add(existing.id);
        byPath.set(op.path, op);
      }
    }

    // 2. Cap & prune stale ACT-* activity log ops so they never bloat or stall real business writes
    const activityOps: PendingWriteOp[] = [];
    const journal = readOfflineSaleJournal();
    const journalSaleIds = new Set(
      (journal.sales || []).map(s => toValidFirestoreDocId(s.invNo, 'INV'))
    );
    const baselineIso = getStoreSyncBaselineIso(currentActiveStoreId);
    const baselineMs = baselineIso ? parseTimeMs(baselineIso) : 0;

    const syncedDocTimesBySubCol = new Map<string, Map<string, number>>();
    if (currentData) {
      const registerSynced = (
        subCol: string,
        prefix: string,
        arr: any[] | undefined,
        getId: (x: any) => string | undefined,
        getTime: (x: any) => string | undefined
      ) => {
        const m = new Map<string, number>();
        (arr || []).forEach(item => {
          const rid = getId(item);
          if (!rid) return;
          const docId = toValidFirestoreDocId(rid, prefix);
          m.set(docId, parseTimeMs(getTime(item)));
        });
        syncedDocTimesBySubCol.set(subCol, m);
      };
      registerSynced(SUB_COLLECTIONS.SALES, 'INV', currentData.sales, s => s.invNo, s => s.updatedAt || s.date);
      registerSynced(SUB_COLLECTIONS.EXPENSES, 'EXP', currentData.expenses, e => e.id, e => e.updatedAt || e.date);
      registerSynced(SUB_COLLECTIONS.DAILY_CLOSINGS, 'DCL', currentData.dailyClosings, d => d.id || d.date, d => d.updatedAt || d.createdAt || d.date);
      registerSynced(SUB_COLLECTIONS.SALES_RETURNS, 'RET', currentData.salesReturns, r => r.returnNo || r.id, r => r.updatedAt || r.returnDate);
      registerSynced(SUB_COLLECTIONS.STOCK_ADJUSTMENTS, 'ADJ', currentData.stockAdjustments, a => a.id, a => a.updatedAt || a.adjustedAt);
      registerSynced(SUB_COLLECTIONS.PURCHASES_LEDGER, 'PL', currentData.purchasesLedger, l => l.id, l => l.updatedAt || l.date);
      registerSynced(SUB_COLLECTIONS.IMEI_RECORDS, 'IMEI', currentData.imeiRecords, r => r.id || r.imei, r => r.updatedAt || r.createdAt);
      registerSynced(SUB_COLLECTIONS.ACTIVITIES, 'ACT', currentData.activities, a => a.id, a => a.updatedAt || a.timestamp);
    }

    for (const op of byPath.values()) {
      const segments = op.path.split('/').filter(Boolean);
      if (segments.length !== 4) continue;
      const [, storeSeg, subCol, docId] = segments;

      if (subCol === SUB_COLLECTIONS.ACTIVITIES) {
        const ageMs = nowMs - parseTimeMs(op.createdAt);
        const syncedActs = syncedDocTimesBySubCol.get(SUB_COLLECTIONS.ACTIVITIES);
        const syncedMs = syncedActs?.get(docId) || 0;
        const storeBaseline = getStoreSyncBaselineIso(storeSeg);
        const storeBaselineMs = storeBaseline ? parseTimeMs(storeBaseline) : baselineMs;
        if (ageMs > MAX_ACT_AGE_MS || (syncedMs > 0 && storeBaselineMs > 0 && syncedMs <= storeBaselineMs)) {
          toDeleteIds.add(op.id);
        } else {
          activityOps.push(op);
        }
        continue;
      }

      // Drop redundant non-delta ops already confirmed synced in currentData before sync baseline
      const rawData = op.data as Record<string, unknown> | undefined;
      const hasPendingDelta =
        Boolean(rawData?._saleInvDelta) ||
        (Array.isArray(rawData?._pendingKhataTxs) && (rawData?._pendingKhataTxs as unknown[]).length > 0);
      if (op.op === 'set' && !hasPendingDelta && syncedDocTimesBySubCol.has(subCol)) {
        if (subCol === SUB_COLLECTIONS.SALES && journalSaleIds.has(docId)) {
          continue;
        }
        const syncedMs = syncedDocTimesBySubCol.get(subCol)!.get(docId) || 0;
        const opMs = Math.max(
          parseTimeMs(typeof rawData?.updatedAt === 'string' ? rawData.updatedAt : undefined),
          parseTimeMs(op.createdAt)
        );
        const storeBaseline = getStoreSyncBaselineIso(storeSeg);
        const storeBaselineMs = storeBaseline ? parseTimeMs(storeBaseline) : baselineMs;
        if (
          syncedMs > 0 &&
          storeBaselineMs > 0 &&
          syncedMs <= storeBaselineMs &&
          opMs <= syncedMs
        ) {
          toDeleteIds.add(op.id);
        }
      }
    }

    if (activityOps.length > MAX_ACT_QUEUED) {
      activityOps.sort((a, b) => parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt));
      for (const staleAct of activityOps.slice(MAX_ACT_QUEUED)) {
        toDeleteIds.add(staleAct.id);
      }
    }

    if (toDeleteIds.size === 0 && updatedOps.length === 0) {
      return 0;
    }

    const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
    const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
    for (const uOp of updatedOps) {
      if (!toDeleteIds.has(uOp.id)) {
        await store.put(uOp);
      }
    }
    for (const delId of toDeleteIds) {
      await store.delete(delId);
    }
    await tx.done;

    await getPendingWrites();
    notifySyncStatusListeners();
    return toDeleteIds.size;
  } catch {
    return 0;
  }
}

async function enqueuePendingWritesBatch(
  entries: Array<{
    op: 'set' | 'delete';
    path: string;
    data?: Record<string, unknown>;
    merge?: boolean;
    lastError?: string;
  }>,
  notify = true
): Promise<Array<{ id: string; path: string; createdAt: string }>> {
  if (entries.length === 0) return [];
  try {
    const idb = await getIDB();
    const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
    const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
    const existingAll = (await store.getAll()) as PendingWriteOp[];
    const byPath = new Map<string, PendingWriteOp>();
    existingAll.forEach(p => byPath.set(p.path, p));

    const now = new Date().toISOString();
    const writtenRefs: Array<{ id: string; path: string; createdAt: string }> = [];

    for (const params of entries) {
      const existingForPath = byPath.get(params.path);
      if (existingForPath) {
        let updatedOp: PendingWriteOp;
        if (params.op === 'delete') {
          updatedOp = {
            ...existingForPath,
            op: 'delete',
            data: undefined,
            merge: undefined,
            createdAt: now,
            lastError: params.lastError || existingForPath.lastError,
          };
        } else if (
          existingForPath.op === 'set' &&
          params.merge !== false &&
          existingForPath.data &&
          params.data
        ) {
          const mergedData: Record<string, unknown> = { ...existingForPath.data, ...params.data };

          // Accumulate offline Khata transactions if multiple credit sales hit the same customer offline
          const prevTxs = Array.isArray(existingForPath.data._pendingKhataTxs)
            ? (existingForPath.data._pendingKhataTxs as KhataTransaction[])
            : [];
          const nextTxs = Array.isArray(params.data._pendingKhataTxs)
            ? (params.data._pendingKhataTxs as KhataTransaction[])
            : [];
          if (prevTxs.length > 0 || nextTxs.length > 0) {
            const txMap = new Map<string, KhataTransaction>();
            [...prevTxs, ...nextTxs].forEach(t => {
              if (t && t.id) txMap.set(t.id, t);
            });
            mergedData._pendingKhataTxs = sortKhataHistoryNewestFirst(Array.from(txMap.values()));
          }

          // Accumulate offline inventory sale deltas if multiple sales hit the same product offline
          const prevDelta = existingForPath.data._saleInvDelta as
            | {
                soldQty?: number;
                soldImeis?: string[];
                variantSoldMap?: Record<string, { qty: number; imeis: string[] }>;
                createdAt?: string;
              }
            | undefined;
          const nextDelta = params.data._saleInvDelta as
            | {
                soldQty?: number;
                soldImeis?: string[];
                variantSoldMap?: Record<string, { qty: number; imeis: string[] }>;
                createdAt?: string;
              }
            | undefined;
          if (prevDelta && nextDelta) {
            const combinedVarMap: Record<string, { qty: number; imeis: string[] }> = {};
            const allVarIds = new Set([
              ...Object.keys(prevDelta.variantSoldMap || {}),
              ...Object.keys(nextDelta.variantSoldMap || {}),
            ]);
            allVarIds.forEach(vid => {
              const a = prevDelta.variantSoldMap?.[vid];
              const b = nextDelta.variantSoldMap?.[vid];
              combinedVarMap[vid] = {
                qty: (a?.qty || 0) + (b?.qty || 0),
                imeis: Array.from(new Set([...(a?.imeis || []), ...(b?.imeis || [])])),
              };
            });
            mergedData._saleInvDelta = {
              soldQty: (prevDelta.soldQty || 0) + (nextDelta.soldQty || 0),
              soldImeis: Array.from(new Set([...(prevDelta.soldImeis || []), ...(nextDelta.soldImeis || [])])),
              variantSoldMap: combinedVarMap,
              createdAt: prevDelta.createdAt || nextDelta.createdAt,
            };
          }

          updatedOp = {
            ...existingForPath,
            op: 'set',
            data: mergedData,
            merge: true,
            createdAt: now,
            lastError: params.lastError || existingForPath.lastError,
          };
        } else {
          updatedOp = {
            ...existingForPath,
            op: 'set',
            data: params.data,
            merge: params.merge,
            createdAt: now,
            lastError: params.lastError || existingForPath.lastError,
          };
        }
        byPath.set(params.path, updatedOp);
        await store.put(updatedOp);
        writtenRefs.push({ id: updatedOp.id, path: updatedOp.path, createdAt: updatedOp.createdAt });
      } else {
        const newOp: PendingWriteOp = {
          id: generateEntityId('PW'),
          op: params.op,
          path: params.path,
          data: params.data,
          merge: params.merge,
          createdAt: now,
          retryCount: 0,
          lastError: params.lastError,
        };
        byPath.set(params.path, newOp);
        await store.put(newOp);
        writtenRefs.push({ id: newOp.id, path: newOp.path, createdAt: newOp.createdAt });
      }
    }

    await tx.done;
    await getPendingWrites();
    if (notify) {
      notifySyncStatusListeners();
    }
    return writtenRefs;
  } catch (err) {
    console.warn('Failed to enqueue pending writes batch in IndexedDB:', err);
    return [];
  }
}

async function removePendingWritesByRefs(
  refs: Array<{ id: string; path: string; createdAt: string }>
): Promise<void> {
  if (refs.length === 0) return;
  try {
    const idb = await getIDB();
    const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
    const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
    for (const ref of refs) {
      const current = (await store.get(ref.id)) as PendingWriteOp | undefined;
      if (current && current.createdAt === ref.createdAt) {
        await store.delete(ref.id);
      }
    }
    await tx.done;
    await getPendingWrites();
    notifySyncStatusListeners();
  } catch {
    // ignore cleanup error; queue retries are idempotent
  }
}

async function updatePendingWritesErrorByRefs(
  refs: Array<{ id: string; path: string; createdAt: string }>,
  lastError: string
): Promise<void> {
  if (refs.length === 0) return;
  try {
    const idb = await getIDB();
    const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
    const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
    for (const ref of refs) {
      const current = (await store.get(ref.id)) as PendingWriteOp | undefined;
      if (current) {
        await store.put({ ...current, lastError });
      }
    }
    await tx.done;
    await getPendingWrites();
    notifySyncStatusListeners();
  } catch {
    // ignore
  }
}

export async function enqueuePendingWrite(params: {
  op: 'set' | 'delete';
  path: string;
  data?: Record<string, unknown>;
  merge?: boolean;
  lastError?: string;
}): Promise<void> {
  await enqueuePendingWritesBatch([params], true);
}

async function awaitWriteWithQuotaAndTimeout(
  writePromise: Promise<void>,
  timeoutMs = 18000
): Promise<void> {
  if (getQuotaExceededFlag()) {
    throw new Error(
      'Daily Firestore free write quota exceeded. Changes are safely saved locally and will auto-retry after quota reset.'
    );
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let rejectRace: ((err: Error) => void) | null = null;

  const racePromise = new Promise<never>((_, reject) => {
    rejectRace = reject;
  });

  const unsubQuota = subscribeQuotaState((exceeded) => {
    if (exceeded && rejectRace) {
      rejectRace(
        new Error(
          'Daily Firestore free write quota exceeded. Changes are safely saved locally and will auto-retry after quota reset.'
        )
      );
    }
  });

  timer = setTimeout(() => {
    if (rejectRace) {
      rejectRace(
        new Error(
          'Cloud write timed out (network or Firestore backoff) — saved locally and queued for auto-retry.'
        )
      );
    }
  }, timeoutMs);

  try {
    await Promise.race([writePromise, racePromise]);
  } finally {
    if (timer) clearTimeout(timer);
    unsubQuota();
  }
}

async function deletePendingOpsBatchFromIDB(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const idb = await getIDB();
  const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
  const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
  for (const id of ids) {
    await store.delete(id);
  }
  await tx.done;
}

async function updatePendingOpsBatchInIDB(opsToUpdate: PendingWriteOp[]): Promise<void> {
  if (opsToUpdate.length === 0) return;
  const idb = await getIDB();
  const tx = idb.transaction(IDB_PENDING_WRITES_STORE, 'readwrite');
  const store = tx.objectStore(IDB_PENDING_WRITES_STORE);
  for (const op of opsToUpdate) {
    await store.put(op);
  }
  await tx.done;
}

function getPendingOpPriority(path: string): number {
  if (path.includes(`/${SUB_COLLECTIONS.SALES}/`)) return 1;
  if (path.includes(`/${SUB_COLLECTIONS.KHATA}/`)) return 2;
  if (path.includes(`/${SUB_COLLECTIONS.INVENTORY}/`)) return 3;
  if (path.includes(`/${SUB_COLLECTIONS.PURCHASES}/`)) return 4;
  if (path.includes(`/${SUB_COLLECTIONS.SALES_RETURNS}/`)) return 5;
  if (path.includes(`/${SUB_COLLECTIONS.EXPENSES}/`)) return 6;
  if (path.includes(`/${SUB_COLLECTIONS.DAILY_CLOSINGS}/`)) return 7;
  if (path.includes(`/${SUB_COLLECTIONS.PURCHASES_LEDGER}/`)) return 8;
  if (path.includes(`/${SUB_COLLECTIONS.IMEI_RECORDS}/`)) return 9;
  if (path.includes(`/${SUB_COLLECTIONS.STOCK_ADJUSTMENTS}/`)) return 10;
  if (path.includes(`/${SUB_COLLECTIONS.ACTIVITIES}/`)) return 99;
  return 20;
}

function estimateJsonByteSize(obj: unknown): number {
  try {
    return JSON.stringify(obj).length;
  } catch {
    return 2048;
  }
}

function estimateReadUnits(docData: unknown): number {
  return Math.max(1, Math.ceil(estimateJsonByteSize(docData) / 4096));
}

const FIRESTORE_SAFE_IMAGE_MAX_BYTES = 680_000;

async function shrinkMediaFieldsUnderLimit(
  payload: Record<string, unknown>,
  maxImageBytes = FIRESTORE_SAFE_IMAGE_MAX_BYTES
): Promise<Record<string, unknown>> {
  const imageFields = [
    'dataUrl',
    'image',
    'invoiceImage',
    'purchasedCustomerImage',
    'receiptImage',
    'logo',
    'shopLogo',
    'invoiceLogo',
    'loginPageLogo',
  ];
  let next: Record<string, unknown> | null = null;

  for (const field of imageFields) {
    const val = (next || payload)[field];
    if (typeof val === 'string' && val.startsWith('data:image/') && val.length > maxImageBytes) {
      try {
        const compressed = await compressDataUrlUnderLimit(val, maxImageBytes);
        if (compressed && compressed.length < val.length) {
          if (!next) next = { ...payload };
          next[field] = compressed;
        }
      } catch {
        // ignore compression fallback error
      }
    }
  }

  const target = next || payload;
  if (typeof target.brandLogosHash === 'string' && estimateJsonByteSize(target) > 850_000) {
    const brandKeys = ['logo', 'shopLogo', 'invoiceLogo', 'loginPageLogo'];
    for (const bk of brandKeys) {
      const val = target[bk];
      if (typeof val === 'string' && val.startsWith('data:image/') && val.length > 180_000) {
        try {
          const compressed = await compressDataUrlUnderLimit(val, 180_000);
          if (compressed && compressed.length < val.length) {
            if (!next) next = { ...payload };
            next[bk] = compressed;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  return next || payload;
}

function fitFirestorePayloadUnder1MiB(payload: Record<string, unknown>): Record<string, unknown> {
  if (estimateJsonByteSize(payload) <= 920_000) return payload;
  const trimmed: Record<string, unknown> = { ...payload };
  const imageKeys = [
    'dataUrl',
    'image',
    'invoiceImage',
    'purchasedCustomerImage',
    'receiptImage',
    'logo',
    'shopLogo',
    'invoiceLogo',
    'loginPageLogo',
  ];
  for (const k of imageKeys) {
    const val = trimmed[k];
    if (typeof val === 'string' && val.length > 880_000) {
      delete trimmed[k];
      if (estimateJsonByteSize(trimmed) <= 920_000) return trimmed;
    }
  }
  if (Array.isArray(trimmed.items) && estimateJsonByteSize(trimmed) > 920_000) {
    trimmed.items = trimmed.items.map((it) => {
      if (it && typeof it === 'object') {
        const copy = { ...(it as Record<string, unknown>) };
        delete copy.image;
        delete copy.purchasedCustomerImage;
        return copy;
      }
      return it;
    });
  }
  return trimmed;
}

async function withReadTimeout<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Read timeout')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function computeMediaHash(dataUrl?: string | null): string {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  if (!dataUrl.startsWith('data:') && dataUrl.length <= 2048) return '';
  return `m_${dataUrl.length}_${dataUrl.slice(20, 44)}_${dataUrl.slice(-24)}`;
}

function getUploadedMediaHashesMap(storeId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(`${MEDIA_HASH_CACHE_PREFIX}${storeId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, string>;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveUploadedMediaHashesMap(storeId: string, map: Record<string, string>): void {
  try {
    localStorage.setItem(`${MEDIA_HASH_CACHE_PREFIX}${storeId}`, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function applyFirestoreDeleteFields(payload: Record<string, unknown>): Record<string, unknown> {
  const deleteList = Array.isArray(payload._deleteFields)
    ? (payload._deleteFields as string[])
    : [];
  const deleteNestedSettings = Array.isArray(payload._deleteNestedSettingsFields)
    ? (payload._deleteNestedSettingsFields as string[])
    : [];
  if (deleteList.length === 0 && deleteNestedSettings.length === 0) {
    return payload;
  }
  const copy: Record<string, unknown> = { ...payload };
  delete copy._deleteFields;
  delete copy._deleteNestedSettingsFields;
  for (const field of deleteList) {
    if (field) {
      copy[field] = deleteField();
    }
  }
  if (deleteNestedSettings.length > 0 && copy.settings && typeof copy.settings === 'object') {
    const nextSettings: Record<string, unknown> = { ...(copy.settings as Record<string, unknown>) };
    for (const sf of deleteNestedSettings) {
      if (sf) {
        nextSettings[sf] = deleteField();
      }
    }
    copy.settings = nextSettings;
  }
  return copy;
}

async function executeDocWriteOrQueue(params: {
  op: 'set' | 'delete';
  path: string;
  data?: Record<string, unknown>;
  merge?: boolean;
}): Promise<void> {
  const safeParams =
    params.op === 'set' && params.data
      ? { ...params, data: await shrinkMediaFieldsUnderLimit(params.data) }
      : params;

  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (isOffline || getQuotaExceededFlag()) {
    await enqueuePendingWrite({
      ...safeParams,
      lastError: isOffline
        ? 'Device offline — queued locally'
        : 'Daily cloud write quota exceeded — saved locally for auto-retry',
    });
    return;
  }

  const performDirectDocWrite = async () => {
    const user = await ensureAnonymousAuth();
    if (!user) return false;
    const segments = safeParams.path.split('/').filter(Boolean);
    const ref = doc(db, ...(segments as [string, ...string[]]));

    if (safeParams.op === 'delete') {
      await awaitWriteWithQuotaAndTimeout(deleteDoc(ref));
    } else {
      const rawCopy = { ...(safeParams.data || {}) };
      const deleteFields = rawCopy._deleteFields;
      const deleteNestedSettings = rawCopy._deleteNestedSettingsFields;
      delete rawCopy._deleteFields;
      delete rawCopy._deleteNestedSettingsFields;
      const sanitized = sanitizeForFirestore(rawCopy) as Record<string, unknown>;
      if (deleteFields !== undefined) sanitized._deleteFields = deleteFields;
      if (deleteNestedSettings !== undefined) sanitized._deleteNestedSettingsFields = deleteNestedSettings;
      const payload = applyFirestoreDeleteFields(fitFirestorePayloadUnder1MiB(sanitized));
      const writeOp =
        safeParams.merge === false ? setDoc(ref, payload) : setDoc(ref, payload, { merge: true });
      await awaitWriteWithQuotaAndTimeout(writeOp);
    }
    return true;
  };

  try {
    const wrote = await performDirectDocWrite();
    if (!wrote) {
      await enqueuePendingWrite({
        ...safeParams,
        lastError: getLastCloudError() || 'Firebase Auth unavailable — queued locally',
      });
      return;
    }
    recordCloudWrite(1);
    setLastCloudError(null);
    notifySyncStatusListeners();
  } catch (err) {
    if (isFirestoreInternalAssertionError(err)) {
      const recovered = await recoverCorruptedFirestoreInstance();
      if (recovered) {
        try {
          const retried = await performDirectDocWrite();
          if (retried) {
            recordCloudWrite(1);
            setLastCloudError(null);
            notifySyncStatusListeners();
            return;
          }
        } catch {
          // fall through to local queue with friendly note
        }
      }
      await enqueuePendingWrite({
        ...safeParams,
        lastError: 'Cloud connection refreshed — queued locally for sync',
      });
      return;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(err)) {
      setQuotaExceededFlag(true, err, 'write');
    } else {
      setLastCloudError(`Cloud sync error (${safeParams.path}): ${errMsg}`);
    }
    await enqueuePendingWrite({
      ...safeParams,
      lastError: errMsg,
    });
  }
}

let assertionRetryTimer: ReturnType<typeof setTimeout> | null = null;

export async function processPendingWritesQueue(
  options?: { manualRetry?: boolean }
): Promise<{ processed: number; failed: number }> {
  if (isQueueFlushing) return { processed: 0, failed: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    notifySyncStatusListeners();
    return { processed: 0, failed: 0 };
  }
  if (getQuotaExceededFlag()) {
    notifySyncStatusListeners();
    return { processed: 0, failed: 0 };
  }

  isQueueFlushing = true;
  notifySyncStatusListeners();

  let processed = 0;
  let failed = 0;
  let assertionRecoveryTriggered = false;

  try {
    await pruneAndDeduplicatePendingWrites();
    const rawOps = await getPendingWrites();
    if (rawOps.length === 0) {
      setLastCloudError(null);
      return { processed: 0, failed: 0 };
    }

    const user = await ensureAnonymousAuth();
    if (!user) {
      const authErr =
        getLastCloudError() ||
        'Firebase Anonymous Auth is not enabled. Please enable Anonymous Sign-in in Firebase Console → Authentication.';
      setLastCloudError(authErr);
      return { processed: 0, failed: rawOps.length };
    }

    // Prioritize business-critical data (sales, khata, inventory, purchases) ahead of activity logs
    const ops = [...rawOps].sort((a, b) => {
      const pa = getPendingOpPriority(a.path);
      const pb = getPendingOpPriority(b.path);
      if (pa !== pb) return pa - pb;
      return parseTimeMs(a.createdAt) - parseTimeMs(b.createdAt);
    });

    const isManual = Boolean(options?.manualRetry);
    const conflictOps: PendingWriteOp[] = [];
    const batchableOps: PendingWriteOp[] = [];

    for (const op of ops) {
      const lowerErr = (op.lastError || '').toLowerCase();
      const canAutoHealSizeError = lowerErr.includes('exceeds the maximum allowed size');
      const isRecoverableAssertionNote =
        lowerErr.includes('internal assertion failed') ||
        lowerErr.includes('unexpected state (id:') ||
        lowerErr.includes('cloud connection refreshed');
      const lastAttemptMs = parseTimeMs(op.lastAttemptAt || op.createdAt);
      const autoHealCooldownElapsed = Date.now() - lastAttemptMs >= 120_000;
      // Auto-heal stuck ("atki hui") entries every 2 minutes instead of stranding them forever
      if (
        !isManual &&
        !canAutoHealSizeError &&
        !isRecoverableAssertionNote &&
        (op.retryCount || 0) >= 5 &&
        op.lastError &&
        !isNeutralQueueNote(op.lastError) &&
        !lowerErr.includes('timed out') &&
        !autoHealCooldownElapsed
      ) {
        continue;
      }
      const segments = op.path.split('/').filter(Boolean);
      const isKhataConflictOp =
        op.op === 'set' && segments.length === 4 && segments[2] === SUB_COLLECTIONS.KHATA;
      const isDelayedInvDeltaOp =
        op.op === 'set' &&
        segments.length === 4 &&
        segments[2] === SUB_COLLECTIONS.INVENTORY &&
        Boolean((op.data as Record<string, unknown> | undefined)?._saleInvDelta) &&
        Date.now() -
          parseTimeMs(
            ((op.data as Record<string, unknown>)?._saleInvDelta as { createdAt?: string } | undefined)?.createdAt
          ) >
          10_000;

      // Auto-heal: once a conflict op has failed >= 3 times, bypass server read deadlock & commit direct merge
      if ((isKhataConflictOp || isDelayedInvDeltaOp) && (op.retryCount || 0) < 3) {
        conflictOps.push(op);
      } else {
        batchableOps.push(op);
      }
    }

    const prepareBatchOpPayload = async (op: PendingWriteOp): Promise<Record<string, unknown>> => {
      const uploadNow = new Date().toISOString();
      const baseData: Record<string, unknown> = { ...(op.data || {}) };
      const pendingKhataTxs = Array.isArray(baseData._pendingKhataTxs)
        ? (baseData._pendingKhataTxs as KhataCustomer['history'])
        : [];
      delete baseData._pendingKhataTxs;
      delete baseData._saleInvDelta;

      const retries = op.retryCount || 0;
      const targetImgMax = retries >= 3 ? 120_000 : retries >= 1 ? 240_000 : FIRESTORE_SAFE_IMAGE_MAX_BYTES;
      const rawData = await shrinkMediaFieldsUnderLimit(baseData, targetImgMax);
      const segments = op.path.split('/').filter(Boolean);
      if (segments.length >= 4 && segments[2] === SUB_COLLECTIONS.MEDIA && typeof rawData.dataUrl === 'string') {
        const nextHash = computeMediaHash(rawData.dataUrl);
        if (nextHash) rawData.hash = nextHash;
      }
      // Preserve existing updatedAt timestamp on retries so already-saved docs don't trigger cross-device re-reads
      if (segments.length >= 4 && segments[2] !== SUB_COLLECTIONS.USERS && !rawData.updatedAt) {
        rawData.updatedAt = op.createdAt || uploadNow;
      }
      if (pendingKhataTxs.length > 0 && !Array.isArray(rawData.history)) {
        rawData.history = pendingKhataTxs;
        if (!rawData.lastUpdated) rawData.lastUpdated = uploadNow;
        rawData.updatedAt = uploadNow;
      }
      const deleteFields = rawData._deleteFields;
      const deleteNestedSettings = rawData._deleteNestedSettingsFields;
      delete rawData._deleteFields;
      delete rawData._deleteNestedSettingsFields;
      const sanitized = sanitizeForFirestore(rawData) as Record<string, unknown>;
      if (deleteFields !== undefined) sanitized._deleteFields = deleteFields;
      if (deleteNestedSettings !== undefined) sanitized._deleteNestedSettingsFields = deleteNestedSettings;
      return applyFirestoreDeleteFields(fitFirestorePayloadUnder1MiB(sanitized));
    };

    const preparedPayloadByOpId = new Map<string, Record<string, unknown>>();
    for (const op of batchableOps) {
      if (op.op !== 'delete') {
        preparedPayloadByOpId.set(op.id, await prepareBatchOpPayload(op));
      }
    }

    const commitSingleOpDirect = async (op: PendingWriteOp): Promise<boolean> => {
      const segments = op.path.split('/').filter(Boolean);
      const ref = doc(db, ...(segments as [string, ...string[]]));
      if (op.op === 'delete') {
        await awaitWriteWithQuotaAndTimeout(deleteDoc(ref), 18000);
      } else {
        const payload = preparedPayloadByOpId.get(op.id) || (await prepareBatchOpPayload(op));
        const writeOp = op.merge === false ? setDoc(ref, payload) : setDoc(ref, payload, { merge: true });
        await awaitWriteWithQuotaAndTimeout(writeOp, 18000);
      }
      await deletePendingOpsBatchFromIDB([op.id]);
      recordCloudWrite(1);
      processed++;
      return true;
    };

    // 1. Flush simple set/delete operations in fast, mobile-safe writeBatches
    // Business ops use tiny 10-op chunks (commit < 1s); activity log deletes use 35-op chunks
    const chunks: PendingWriteOp[][] = [];
    let curChunk: PendingWriteOp[] = [];
    let curChunkBytes = 0;

    for (const op of batchableOps) {
      const prePayload = preparedPayloadByOpId.get(op.id);
      const estBytes = op.op === 'delete' ? 200 : estimateJsonByteSize(prePayload || op.data || {});
      const isActivityOp = getPendingOpPriority(op.path) >= 90;
      const chunkMaxOps = isActivityOp ? 35 : 10;
      if (curChunk.length >= chunkMaxOps || (curChunk.length > 0 && curChunkBytes + estBytes > 600_000)) {
        chunks.push(curChunk);
        curChunk = [];
        curChunkBytes = 0;
      }
      curChunk.push(op);
      curChunkBytes += estBytes;
    }
    if (curChunk.length > 0) {
      chunks.push(curChunk);
    }

    let consecutiveNetworkTimeouts = 0;
    for (const chunk of chunks) {
      if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        break;
      }
      if (consecutiveNetworkTimeouts >= 2) {
        break;
      }
      try {
        const batch = writeBatch(db);
        for (const op of chunk) {
          const segments = op.path.split('/').filter(Boolean);
          const ref = doc(db, ...(segments as [string, ...string[]]));
          if (op.op === 'delete') {
            batch.delete(ref);
          } else {
            const payload = preparedPayloadByOpId.get(op.id) || (await prepareBatchOpPayload(op));
            if (op.merge === false) {
              batch.set(ref, payload);
            } else {
              batch.set(ref, payload, { merge: true });
            }
          }
        }
        await awaitWriteWithQuotaAndTimeout(batch.commit(), 20000);
        await deletePendingOpsBatchFromIDB(chunk.map(o => o.id));
        recordCloudWrite(chunk.length);
        processed += chunk.length;
        consecutiveNetworkTimeouts = 0;
      } catch (batchErr) {
        if (isQuotaError(batchErr)) {
          setQuotaExceededFlag(true, batchErr, 'write');
          break;
        }
        if (isFirestoreInternalAssertionError(batchErr)) {
          await recoverCorruptedFirestoreInstance();
          assertionRecoveryTriggered = true;
          await updatePendingOpsBatchInIDB(
            chunk.map(op => ({
              ...op,
              retryCount: op.retryCount || 0,
              lastError: 'Cloud connection refreshed — retrying sync',
            }))
          );
          break;
        }
        // Isolate if 1 bad op broke a multi-op batch, but abort quickly if network itself is timing out
        if (chunk.length > 1) {
          const failedUpdates: PendingWriteOp[] = [];
          for (const op of chunk) {
            if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
              break;
            }
            if (consecutiveNetworkTimeouts >= 2) {
              break;
            }
            try {
              await commitSingleOpDirect(op);
              consecutiveNetworkTimeouts = 0;
            } catch (singleErr) {
              failed++;
              if (isQuotaError(singleErr)) {
                setQuotaExceededFlag(true, singleErr, 'write');
                break;
              }
              if (isFirestoreInternalAssertionError(singleErr)) {
                await recoverCorruptedFirestoreInstance();
                assertionRecoveryTriggered = true;
                failedUpdates.push({
                  ...op,
                  retryCount: op.retryCount || 0,
                  lastError: 'Cloud connection refreshed — retrying sync',
                });
                break;
              }
              const errMsg = singleErr instanceof Error ? singleErr.message : String(singleErr);
              if (errMsg.toLowerCase().includes('timed out')) {
                consecutiveNetworkTimeouts++;
              }
              failedUpdates.push({
                ...op,
                retryCount: (op.retryCount || 0) + 1,
                lastAttemptAt: new Date().toISOString(),
                lastError: errMsg,
              });
              setLastCloudError(`Cloud sync error (${op.path}): ${errMsg}`);
            }
          }
          if (failedUpdates.length > 0) {
            await updatePendingOpsBatchInIDB(failedUpdates);
          }
          if (assertionRecoveryTriggered) break;
        } else {
          failed++;
          const op = chunk[0];
          const errMsg = batchErr instanceof Error ? batchErr.message : String(batchErr);
          if (errMsg.toLowerCase().includes('timed out')) {
            consecutiveNetworkTimeouts++;
          }
          await updatePendingOpsBatchInIDB([
            {
              ...op,
              retryCount: (op.retryCount || 0) + 1,
              lastAttemptAt: new Date().toISOString(),
              lastError: errMsg,
            },
          ]);
          setLastCloudError(`Cloud sync error (${op.path}): ${errMsg}`);
        }
      }
    }

    // 2. Process conflict-checked ops (Khata & delayed Inventory sale deltas) with capped server read timeout
    for (const op of conflictOps) {
      if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        break;
      }
      try {
        const segments = op.path.split('/').filter(Boolean);
        const ref = doc(db, ...(segments as [string, ...string[]]));
        const uploadNow = new Date().toISOString();
        const rawData: Record<string, unknown> = { ...(op.data || {}) };
        const pendingKhataTxs = Array.isArray(rawData._pendingKhataTxs)
          ? (rawData._pendingKhataTxs as KhataCustomer['history'])
          : [];
        const saleInvDelta = rawData._saleInvDelta as
          | {
              soldQty?: number;
              soldImeis?: string[];
              variantSoldMap?: Record<string, { qty: number; imeis: string[] }>;
              createdAt?: string;
            }
          | undefined;
        delete rawData._pendingKhataTxs;
        delete rawData._saleInvDelta;

        if (segments.length >= 4 && segments[2] !== SUB_COLLECTIONS.USERS && !rawData.updatedAt) {
          rawData.updatedAt = op.createdAt || uploadNow;
        }

        let finalPayload: Record<string, unknown> = rawData;
        let extraReads = 0;

        if (segments.length === 4 && segments[2] === SUB_COLLECTIONS.KHATA) {
          try {
            const srvSnap = await withReadTimeout(getDocFromServer(ref), 5000).catch(() => getDoc(ref));
            if (srvSnap && !srvSnap.metadata?.fromCache) extraReads++;
            if (srvSnap && srvSnap.exists()) {
              const srvCust = srvSnap.data() as KhataCustomer;
              if (pendingKhataTxs.length > 0) {
                const srvHist = Array.isArray(srvCust.history) ? srvCust.history : [];
                const deletedSet = new Set(srvCust.deletedTxIds || []);
                const existingIds = new Set(srvHist.map(t => t.id));
                const newTxs = pendingKhataTxs.filter(
                  t => t && t.id && !deletedSet.has(t.id) && !existingIds.has(t.id)
                );
                let nextBal = Number(srvCust.balance) || 0;
                for (const tx of newTxs) {
                  const amt = Number(tx.amount) || 0;
                  nextBal += tx.type === 'credit' ? amt : -amt;
                }
                finalPayload = {
                  balance: nextBal,
                  lastUpdated: uploadNow,
                  updatedAt: uploadNow,
                  history: sortKhataHistoryNewestFirst([
                    ...sortKhataHistoryNewestFirst(newTxs),
                    ...srvHist,
                  ]),
                };
              } else if (Array.isArray(rawData.history)) {
                const mergedCust = mergeKhataCustomerRecords(
                  srvCust,
                  { ...(rawData as unknown as KhataCustomer), updatedAt: uploadNow },
                  false
                );
                finalPayload = { ...mergedCust, updatedAt: uploadNow };
              }
            } else if (pendingKhataTxs.length > 0) {
              finalPayload = {
                ...rawData,
                history: pendingKhataTxs,
                lastUpdated: uploadNow,
                updatedAt: uploadNow,
              };
            }
          } catch {
            // fallback to rawData
          }
        } else if (
          segments.length === 4 &&
          segments[2] === SUB_COLLECTIONS.INVENTORY &&
          saleInvDelta &&
          (saleInvDelta.soldQty || (saleInvDelta.soldImeis && saleInvDelta.soldImeis.length > 0))
        ) {
          try {
            const srvSnap = await withReadTimeout(getDocFromServer(ref), 5000).catch(() => getDoc(ref));
            if (srvSnap && !srvSnap.metadata?.fromCache) extraReads++;
            if (srvSnap && srvSnap.exists()) {
              const srvInv = srvSnap.data() as InventoryItem;
              const srvMs = parseTimeMs(srvInv.updatedAt || srvInv.createdAt);
              const saleBaseMs = parseTimeMs(saleInvDelta.createdAt);
              if (srvMs > saleBaseMs) {
                const soldQty = Number(saleInvDelta.soldQty) || 0;
                const soldImeisLower = new Set(
                  (saleInvDelta.soldImeis || []).map(im => im.trim().toLowerCase()).filter(Boolean)
                );
                const srvImeis = Array.isArray(srvInv.imeis)
                  ? srvInv.imeis
                  : srvInv.imei
                  ? srvInv.imei.split(',').map(s => s.trim()).filter(Boolean)
                  : [];
                const nextImeis = srvImeis.filter(im => !soldImeisLower.has(im.trim().toLowerCase()));
                const nextVariants = Array.isArray(srvInv.variants)
                  ? srvInv.variants.map(v => {
                      const vDelta = v.id ? saleInvDelta.variantSoldMap?.[v.id] : undefined;
                      if (!vDelta && soldImeisLower.size === 0) return v;
                      const curVImeis = Array.isArray(v.imeis) ? v.imeis.filter(Boolean) : [];
                      const vSoldImeisLower = new Set(
                        (vDelta?.imeis || []).map(im => im.trim().toLowerCase()).filter(Boolean)
                      );
                      const nextVImeis = curVImeis.filter(
                        im => !vSoldImeisLower.has(im.trim().toLowerCase()) && !soldImeisLower.has(im.trim().toLowerCase())
                      );
                      const curVQty = v.qty === '' || v.qty === undefined ? curVImeis.length : Number(v.qty) || 0;
                      return {
                        ...v,
                        qty: Math.max(0, curVQty - (vDelta?.qty || 0)),
                        imeis: nextVImeis,
                      };
                    })
                  : srvInv.variants;

                finalPayload = {
                  qty: Math.max(0, (Number(srvInv.qty) || 0) - soldQty),
                  imeis: nextImeis,
                  imei: nextImeis.length > 0 ? nextImeis.join(', ') : null,
                  ...(nextVariants !== undefined ? { variants: nextVariants } : {}),
                  updatedAt: uploadNow,
                };
              }
            }
          } catch {
            // fallback to rawData
          }
        }

        if (extraReads > 0) recordCloudRead(extraReads);

        const retries = op.retryCount || 0;
        const targetImgMax = retries >= 3 ? 120_000 : retries >= 1 ? 240_000 : FIRESTORE_SAFE_IMAGE_MAX_BYTES;
        finalPayload = await shrinkMediaFieldsUnderLimit(finalPayload, targetImgMax);
        const deleteFields = finalPayload._deleteFields;
        const deleteNestedSettings = finalPayload._deleteNestedSettingsFields;
        delete finalPayload._deleteFields;
        delete finalPayload._deleteNestedSettingsFields;
        const sanitized = sanitizeForFirestore(finalPayload) as Record<string, unknown>;
        if (deleteFields !== undefined) sanitized._deleteFields = deleteFields;
        if (deleteNestedSettings !== undefined) sanitized._deleteNestedSettingsFields = deleteNestedSettings;
        const payload = applyFirestoreDeleteFields(fitFirestorePayloadUnder1MiB(sanitized));
        const writeOp =
          op.merge === false ? setDoc(ref, payload) : setDoc(ref, payload, { merge: true });
        await awaitWriteWithQuotaAndTimeout(writeOp, 18000);
        await deletePendingOpsBatchFromIDB([op.id]);
        recordCloudWrite(1);
        processed++;
      } catch (err) {
        failed++;
        if (isFirestoreInternalAssertionError(err)) {
          await recoverCorruptedFirestoreInstance();
          assertionRecoveryTriggered = true;
          await updatePendingOpsBatchInIDB([
            {
              ...op,
              retryCount: op.retryCount || 0,
              lastAttemptAt: new Date().toISOString(),
              lastError: 'Cloud connection refreshed — retrying sync',
            },
          ]);
          break;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        await updatePendingOpsBatchInIDB([
          {
            ...op,
            retryCount: (op.retryCount || 0) + 1,
            lastAttemptAt: new Date().toISOString(),
            lastError: errMsg,
          },
        ]);
        if (isQuotaError(err)) {
          setQuotaExceededFlag(true, err, 'write');
          break;
        } else {
          setLastCloudError(`Cloud sync error (${op.path}): ${errMsg}`);
        }
      }
    }

    const remaining = await getPendingWrites();
    if (failed === 0 && (processed > 0 || remaining.length === 0)) {
      setLastCloudError(null);
    }
  } finally {
    isQueueFlushing = false;
    notifySyncStatusListeners();
    if (assertionRecoveryTriggered && !assertionRetryTimer && !getQuotaExceededFlag()) {
      assertionRetryTimer = setTimeout(() => {
        assertionRetryTimer = null;
        processPendingWritesQueue({ manualRetry: true }).catch(() => {});
      }, 1500);
    }
  }

  return { processed, failed };
}

let syncEngineStarted = false;
export function startSyncBackgroundLoop(): void {
  if (syncEngineStarted || typeof window === 'undefined') return;
  syncEngineStarted = true;

  getPendingWrites().then(() => {
    notifySyncStatusListeners();
    processPendingWritesQueue().catch(() => {});
  });

  setInterval(() => {
    if (navigator.onLine && !getQuotaExceededFlag()) {
      processPendingWritesQueue().catch(() => {});
    }
  }, 30_000);

  window.addEventListener('online', () => {
    setLastCloudError(null);
    notifySyncStatusListeners();
    processPendingWritesQueue().catch(() => {});
  });

  window.addEventListener('offline', () => {
    notifySyncStatusListeners();
  });

  subscribeQuotaState(() => notifySyncStatusListeners());
  subscribeCloudError(() => notifySyncStatusListeners());
}

// ==================== AUTOMATIC 7-DAY BACKUPS IN IDB ====================

let lastBackupSavedStamp = 0;

export async function saveDailyAutomaticBackup(storeId: string, data: AppData, force = false): Promise<void> {
  try {
    const hasMeaningfulData =
      (data.inventory?.length || 0) > 0 ||
      (data.sales?.length || 0) > 0 ||
      (data.khata?.length || 0) > 0 ||
      (data.expenses?.length || 0) > 0 ||
      (data.supplierPurchases?.length || 0) > 0;
    if (!hasMeaningfulData) return;

    const nowMs = Date.now();
    if (!force && nowMs - lastBackupSavedStamp < 5 * 60 * 1000) {
      return; // throttle frequent updates
    }
    lastBackupSavedStamp = nowMs;

    const today = new Date().toISOString().slice(0, 10);
    const id = `${storeId}_${today}`;
    const idb = await getIDB();

    const snapshot: DailyBackupSnapshot = {
      id,
      storeId,
      date: today,
      createdAt: new Date().toISOString(),
      data: {
        ...data,
        backupVersion: CURRENT_BACKUP_VERSION,
        lastModified: data.lastModified || new Date().toISOString(),
      },
    };
    await idb.put(IDB_BACKUPS_STORE, snapshot);

    // Keep only the latest 7 daily backups for this store
    const allBackups = (await idb.getAll(IDB_BACKUPS_STORE)) as DailyBackupSnapshot[];
    const storeBackups = allBackups
      .filter(b => b.storeId === storeId)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (storeBackups.length > MAX_DAILY_BACKUPS) {
      const toDelete = storeBackups.slice(MAX_DAILY_BACKUPS);
      for (const old of toDelete) {
        await idb.delete(IDB_BACKUPS_STORE, old.id);
      }
    }
  } catch (err) {
    console.warn('Automatic daily backup notice:', err);
  }
}

export async function listAutomaticBackups(storeId?: string): Promise<DailyBackupSnapshot[]> {
  const sid = storeId || currentActiveStoreId || DEFAULT_STORE_ID;
  try {
    const idb = await getIDB();
    const allBackups = (await idb.getAll(IDB_BACKUPS_STORE)) as DailyBackupSnapshot[];
    return allBackups
      .filter(b => b.storeId === sid)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, MAX_DAILY_BACKUPS);
  } catch (err) {
    console.warn('List automatic backups notice:', err);
    return [];
  }
}

// ==================== FIRESTORE CRUD WITH PENDING-WRITES QUEUE ====================

export async function saveSaleAtomic(
  params: {
    sale: SaleRecord;
    inventoryUpdates: Array<{
      id: string;
      newQty: number;
      remainingImeis?: string[];
      variants?: MobileVariant[];
      updatedAt?: string;
    }>;
    khataUpdate?: {
      customerId: string;
      newBalance: number;
      transaction: KhataTransaction;
    };
    activity?: ActivityLog;
  },
  targetStoreId?: string
): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const { sale, inventoryUpdates, khataUpdate, activity } = params;
  const now = new Date().toISOString();
  const saleWithTs: SaleRecord = { ...sale, updatedAt: sale.updatedAt || now };
  const saleDocId = toValidFirestoreDocId(sale.invNo, 'INV');

  const buildInvUpdatePayload = (invUpdate: {
    id: string;
    newQty: number;
    remainingImeis?: string[];
    variants?: MobileVariant[];
    updatedAt?: string;
  }): Record<string, unknown> => {
    const updateData: Record<string, unknown> = {
      qty: invUpdate.newQty,
      updatedAt: invUpdate.updatedAt || now,
    };
    if (invUpdate.remainingImeis !== undefined) {
      updateData.imeis = invUpdate.remainingImeis;
      updateData.imei = invUpdate.remainingImeis.length > 0 ? invUpdate.remainingImeis.join(', ') : null;
    }
    if (invUpdate.variants !== undefined) {
      updateData.variants = invUpdate.variants;
    }
    return updateData;
  };

  const buildQueuedEntries = (reason?: string) => {
    const entries: Array<{
      op: 'set' | 'delete';
      path: string;
      data?: Record<string, unknown>;
      merge?: boolean;
      lastError?: string;
    }> = [
      {
        op: 'set',
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.SALES}/${saleDocId}`,
        data: sanitizeForFirestore(saleWithTs) as Record<string, unknown>,
        merge: true,
        lastError: reason,
      },
    ];
    for (const invUpdate of inventoryUpdates) {
      const invId = toValidFirestoreDocId(invUpdate.id, 'STK');
      const updateData = buildInvUpdatePayload(invUpdate);
      const soldLines = saleWithTs.items.filter(s => s.id === invUpdate.id);
      const soldQty = soldLines.reduce((sum, s) => sum + (Number(s.qty) || 0), 0);
      const soldImeis = soldLines.flatMap(s => s.imeis || (s.imei ? [s.imei] : [])).filter(Boolean);
      const variantSoldMap: Record<string, { qty: number; imeis: string[] }> = {};
      for (const sl of soldLines) {
        if (sl.variantId) {
          if (!variantSoldMap[sl.variantId]) variantSoldMap[sl.variantId] = { qty: 0, imeis: [] };
          variantSoldMap[sl.variantId].qty += Number(sl.qty) || 0;
          const vImeis = sl.imeis || (sl.imei ? [sl.imei] : []);
          variantSoldMap[sl.variantId].imeis.push(...vImeis);
        }
      }
      entries.push({
        op: 'set',
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.INVENTORY}/${invId}`,
        data: {
          ...(sanitizeForFirestore(updateData) as Record<string, unknown>),
          _saleInvDelta: {
            soldQty,
            soldImeis,
            variantSoldMap,
            createdAt: now,
          },
        },
        merge: true,
        lastError: reason,
      });
    }
    if (khataUpdate) {
      const kId = toValidFirestoreDocId(khataUpdate.customerId, 'KHT');
      entries.push({
        op: 'set',
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.KHATA}/${kId}`,
        data: {
          ...(sanitizeForFirestore({
            balance: khataUpdate.newBalance,
            lastUpdated: now,
            updatedAt: now,
          }) as Record<string, unknown>),
          _pendingKhataTxs: [khataUpdate.transaction],
        },
        merge: true,
        lastError: reason,
      });
    }
    if (activity) {
      const actId = toValidFirestoreDocId(activity.id, 'ACT');
      entries.push({
        op: 'set',
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.ACTIVITIES}/${actId}`,
        data: sanitizeForFirestore(activity) as Record<string, unknown>,
        merge: true,
        lastError: reason,
      });
    }
    return entries;
  };

  const isOfflineOrQuota =
    (typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag();

  // ALWAYS persist all sale + inventory + khata + activity ops in ONE atomic IndexedDB transaction
  // BEFORE attempting any network write so mobile backgrounding/timeouts can never lose a sale.
  const preQueuedRefs = await enqueuePendingWritesBatch(
    buildQueuedEntries(
      isOfflineOrQuota ? 'Offline or quota cooldown' : 'Syncing sale to cloud...'
    ),
    isOfflineOrQuota
  );

  if (isOfflineOrQuota) {
    return;
  }

  try {
    const user = await ensureAnonymousAuth();
    if (!user) {
      await updatePendingWritesErrorByRefs(
        preQueuedRefs,
        getLastCloudError() || 'Firebase Auth unavailable'
      );
      return;
    }

    const batch = writeBatch(db);

    const saleDocRef = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.SALES, saleDocId);
    batch.set(saleDocRef, sanitizeForFirestore(saleWithTs) as Record<string, unknown>, { merge: true });

    for (const invUpdate of inventoryUpdates) {
      const invDocRef = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.INVENTORY, toValidFirestoreDocId(invUpdate.id, 'STK'));
      const updateData = buildInvUpdatePayload(invUpdate);
      batch.set(invDocRef, sanitizeForFirestore(updateData) as Record<string, unknown>, { merge: true });
    }

    if (khataUpdate) {
      const khataDocRef = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.KHATA, toValidFirestoreDocId(khataUpdate.customerId, 'KHT'));
      const custSnap = await getDoc(khataDocRef);
      if (custSnap.exists()) {
        const currentData = custSnap.data() as KhataCustomer;
        const currentHistory = Array.isArray(currentData.history) ? currentData.history : [];
        batch.set(
          khataDocRef,
          sanitizeForFirestore({
            balance: khataUpdate.newBalance,
            lastUpdated: now,
            updatedAt: now,
            history: sortKhataHistoryNewestFirst([khataUpdate.transaction, ...currentHistory]),
          }) as Record<string, unknown>,
          { merge: true }
        );
      }
    }

    if (activity) {
      const actDocRef = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.ACTIVITIES, toValidFirestoreDocId(activity.id, 'ACT'));
      const activityPayload: ActivityLog = {
        ...activity,
        updatedAt: activity.updatedAt || activity.timestamp || now,
      };
      batch.set(actDocRef, sanitizeForFirestore(activityPayload) as Record<string, unknown>);
    }

    await awaitWriteWithQuotaAndTimeout(batch.commit());
    await removePendingWritesByRefs(preQueuedRefs);
    recordCloudWrite(1 + inventoryUpdates.length + (khataUpdate ? 1 : 0) + (activity ? 1 : 0));
    setLastCloudError(null);
    notifySyncStatusListeners();
  } catch (err) {
    if (isFirestoreInternalAssertionError(err)) {
      recoverCorruptedFirestoreInstance().catch(() => {});
      await updatePendingWritesErrorByRefs(
        preQueuedRefs,
        'Cloud connection refreshed — queued for sync'
      );
      return;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(err)) {
      setQuotaExceededFlag(true, err, 'write');
    } else {
      setLastCloudError(`Atomic sale sync failed: ${errMsg}`);
    }
    await updatePendingWritesErrorByRefs(preQueuedRefs, errMsg);
  }
}

export async function deleteSaleFromFirestore(invNo: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(invNo, 'INV');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.SALES}/${docId}`,
  });
}

export async function updateSaleInFirestore(sale: SaleRecord, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(sale.invNo, 'INV');
  const payload = { ...sale, updatedAt: sale.updatedAt || new Date().toISOString() };
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.SALES}/${docId}`,
    data: payload as unknown as Record<string, unknown>,
    merge: true,
  });
}

async function offloadInlineFieldsToMedia(
  storeId: string,
  payload: Record<string, unknown>,
  fieldSpecs: Array<{
    field: string;
    mediaIdField: string;
    hashField: string;
    mediaDocId: string;
  }>
): Promise<Record<string, unknown>> {
  const next: Record<string, unknown> = { ...payload };
  const deleteList: string[] = Array.isArray(next._deleteFields)
    ? [...(next._deleteFields as string[])]
    : [];
  const uploadedHashes = getUploadedMediaHashesMap(storeId);
  let hashMapChanged = false;

  for (const spec of fieldSpecs) {
    const val = next[spec.field];
    if (typeof val === 'string' && val.startsWith('data:') && val.length > 2048) {
      const safeVal =
        val.startsWith('data:image/') && val.length > FIRESTORE_SAFE_IMAGE_MAX_BYTES
          ? await compressDataUrlUnderLimit(val, FIRESTORE_SAFE_IMAGE_MAX_BYTES)
          : val;
      const hash = computeMediaHash(safeVal);
      next[spec.mediaIdField] = spec.mediaDocId;
      next[spec.hashField] = hash;
      delete next[spec.field];
      if (!deleteList.includes(spec.field)) {
        deleteList.push(spec.field);
      }
      if (uploadedHashes[spec.mediaDocId] !== hash) {
        uploadedHashes[spec.mediaDocId] = hash;
        hashMapChanged = true;
        try {
          const idb = await getIDB();
          await idb.put(IDB_MEDIA_CACHE_STORE, {
            id: `${storeId}_${spec.mediaDocId}`,
            dataUrl: safeVal,
            hash,
            updatedAt: new Date().toISOString(),
          });
        } catch {
          // ignore media cache write failure
        }
        await executeDocWriteOrQueue({
          op: 'set',
          path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.MEDIA}/${spec.mediaDocId}`,
          data: {
            dataUrl: safeVal,
            hash,
            updatedAt: new Date().toISOString(),
          },
          merge: true,
        });
      }
    } else if (val === '' || val === null) {
      if (!deleteList.includes(spec.field)) deleteList.push(spec.field);
      if (!deleteList.includes(spec.mediaIdField)) deleteList.push(spec.mediaIdField);
      if (!deleteList.includes(spec.hashField)) deleteList.push(spec.hashField);
      delete next[spec.field];
      delete next[spec.mediaIdField];
      delete next[spec.hashField];
    }
  }

  if (hashMapChanged) {
    saveUploadedMediaHashesMap(storeId, uploadedHashes);
  }
  if (deleteList.length > 0) {
    next._deleteFields = deleteList;
  }
  return next;
}

const missingMediaCooldownMap = new Map<string, number>();

export async function fetchMediaDocIfMissing(
  storeId: string,
  mediaDocId: string,
  expectedHash?: string
): Promise<string | null> {
  if (!mediaDocId) return null;
  const safeStoreId = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const idbKey = `${safeStoreId}_${mediaDocId}`;

  // 1. Check persistent IndexedDB media_cache FIRST (0 Firestore reads across refreshes & logins)
  try {
    const idb = await getIDB();
    const cached = (await idb.get(IDB_MEDIA_CACHE_STORE, idbKey)) as
      | { id: string; dataUrl?: string; hash?: string }
      | undefined;
    if (
      cached &&
      typeof cached.dataUrl === 'string' &&
      cached.dataUrl.length > 0 &&
      (!expectedHash || cached.hash === expectedHash)
    ) {
      return cached.dataUrl;
    }
  } catch {
    // ignore IDB cache read error and fall back
  }

  if (getQuotaExceededFlag()) return null;
  const missAt = missingMediaCooldownMap.get(idbKey) || 0;
  if (missAt > 0 && Date.now() - missAt < 15 * 60 * 1000) {
    return null;
  }

  const cacheKey = `${safeStoreId}/${mediaDocId}/${expectedHash || ''}`;
  const existing = inFlightMediaFetchMap.get(cacheKey);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const authUser = await ensureAnonymousAuth();
      if (!authUser) return null;
      const ref = doc(db, STORES_COLLECTION, safeStoreId, SUB_COLLECTIONS.MEDIA, mediaDocId);
      const snap = await getDoc(ref);
      if (!snap.metadata?.fromCache) recordCloudRead(estimateReadUnits(snap.exists() ? snap.data() : {}));
      if (!snap.exists()) {
        missingMediaCooldownMap.set(idbKey, Date.now());
        return null;
      }
      const dataUrl = snap.data()?.dataUrl;
      if (typeof dataUrl === 'string' && dataUrl.length > 0) {
        const uploadedHashes = getUploadedMediaHashesMap(safeStoreId);
        const h = String(snap.data()?.hash || computeMediaHash(dataUrl) || '');
        if (h) {
          uploadedHashes[mediaDocId] = h;
          saveUploadedMediaHashesMap(safeStoreId, uploadedHashes);
        }
        try {
          const idb = await getIDB();
          await idb.put(IDB_MEDIA_CACHE_STORE, {
            id: idbKey,
            dataUrl,
            hash: h,
            updatedAt: new Date().toISOString(),
          });
        } catch {
          // ignore IDB media cache put failure
        }
        return dataUrl;
      }
      missingMediaCooldownMap.set(idbKey, Date.now());
      return null;
    } catch (err) {
      if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'read');
      return null;
    } finally {
      setTimeout(() => {
        if (inFlightMediaFetchMap.get(cacheKey) === promise) {
          inFlightMediaFetchMap.delete(cacheKey);
        }
      }, 30_000);
    }
  })();

  inFlightMediaFetchMap.set(cacheKey, promise);
  return promise;
}

export async function fetchBrandLogosIfMissing(
  storeId?: string,
  expectedHash?: string
): Promise<{
  logo?: string;
  shopLogo?: string;
  invoiceLogo?: string;
  loginPageLogo?: string;
  brandLogosHash?: string;
} | null> {
  const safeStoreId = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const idbKey = `${safeStoreId}_BRAND_LOGOS`;

  try {
    const idb = await getIDB();
    const cached = (await idb.get(IDB_MEDIA_CACHE_STORE, idbKey)) as
      | {
          id: string;
          logo?: string;
          shopLogo?: string;
          invoiceLogo?: string;
          loginPageLogo?: string;
          brandLogosHash?: string;
        }
      | undefined;
    if (
      cached &&
      (!expectedHash || cached.brandLogosHash === expectedHash) &&
      (cached.logo || cached.shopLogo || cached.invoiceLogo || cached.loginPageLogo)
    ) {
      return {
        logo: cached.logo,
        shopLogo: cached.shopLogo,
        invoiceLogo: cached.invoiceLogo,
        loginPageLogo: cached.loginPageLogo,
        brandLogosHash: cached.brandLogosHash,
      };
    }
  } catch {
    // ignore
  }

  if (getQuotaExceededFlag()) return null;
  if (inFlightBrandLogosFetch) return inFlightBrandLogosFetch;
  const missAt = missingMediaCooldownMap.get(idbKey) || 0;
  if (missAt > 0 && Date.now() - missAt < 15 * 60 * 1000) return null;

  inFlightBrandLogosFetch = (async () => {
    try {
      const authUser = await ensureAnonymousAuth();
      if (!authUser) return null;
      const ref = doc(db, STORES_COLLECTION, safeStoreId, SUB_COLLECTIONS.MEDIA, 'BRAND_LOGOS');
      const snap = await getDoc(ref);
      if (!snap.metadata?.fromCache) recordCloudRead(estimateReadUnits(snap.exists() ? snap.data() : {}));
      if (!snap.exists()) {
        missingMediaCooldownMap.set(idbKey, Date.now());
        return null;
      }
      const d = snap.data() as Record<string, unknown>;
      const result = {
        logo: typeof d.logo === 'string' ? d.logo : undefined,
        shopLogo: typeof d.shopLogo === 'string' ? d.shopLogo : undefined,
        invoiceLogo: typeof d.invoiceLogo === 'string' ? d.invoiceLogo : undefined,
        loginPageLogo: typeof d.loginPageLogo === 'string' ? d.loginPageLogo : undefined,
        brandLogosHash: typeof d.brandLogosHash === 'string' ? d.brandLogosHash : undefined,
      };
      try {
        const idb = await getIDB();
        await idb.put(IDB_MEDIA_CACHE_STORE, {
          id: idbKey,
          ...result,
          updatedAt: new Date().toISOString(),
        });
      } catch {
        // ignore
      }
      return result;
    } catch (err) {
      if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'read');
      return null;
    } finally {
      setTimeout(() => {
        inFlightBrandLogosFetch = null;
      }, 30_000);
    }
  })();

  return inFlightBrandLogosFetch;
}

export async function saveInventoryItemToFirestore(item: InventoryItem, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(item.id, 'STK');
  const basePayload = { ...item, updatedAt: item.updatedAt || new Date().toISOString() } as Record<string, unknown>;
  const payload = await offloadInlineFieldsToMedia(storeId, basePayload, [
    {
      field: 'image',
      mediaIdField: 'imageMediaId',
      hashField: 'imageHash',
      mediaDocId: `${docId}_img`,
    },
    {
      field: 'purchasedCustomerImage',
      mediaIdField: 'purchasedCustomerImageMediaId',
      hashField: 'purchasedCustomerImageHash',
      mediaDocId: `${docId}_cust`,
    },
  ]);
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.INVENTORY}/${docId}`,
    data: payload,
    merge: true,
  });
}

export async function deleteInventoryItemFromFirestore(id: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(id, 'STK');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.INVENTORY}/${docId}`,
  });
}

export async function saveKhataCustomerToFirestore(customer: KhataCustomer, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(customer.id, 'KHT');
  const basePayload = {
    ...customer,
    updatedAt: customer.updatedAt || customer.lastUpdated || new Date().toISOString(),
  } as Record<string, unknown>;
  const payload = await offloadInlineFieldsToMedia(storeId, basePayload, [
    {
      field: 'image',
      mediaIdField: 'imageMediaId',
      hashField: 'imageHash',
      mediaDocId: `${docId}_img`,
    },
  ]);
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.KHATA}/${docId}`,
    data: payload,
    merge: true,
  });
}

export async function deleteKhataCustomerFromFirestore(id: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(id, 'KHT');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.KHATA}/${docId}`,
  });
}

export async function saveExpenseItemToFirestore(expense: ExpenseItem, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(expense.id, 'EXP');
  const basePayload = { ...expense, updatedAt: expense.updatedAt || new Date().toISOString() } as Record<string, unknown>;
  const payload = await offloadInlineFieldsToMedia(storeId, basePayload, [
    {
      field: 'image',
      mediaIdField: 'imageMediaId',
      hashField: 'imageHash',
      mediaDocId: `${docId}_img`,
    },
  ]);
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.EXPENSES}/${docId}`,
    data: payload,
    merge: true,
  });
}

export async function deleteExpenseItemFromFirestore(id: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(id, 'EXP');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.EXPENSES}/${docId}`,
  });
}

export async function saveActivityLogToFirestore(activity: ActivityLog, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(activity.id, 'ACT');
  const payload = { ...activity, updatedAt: activity.updatedAt || activity.timestamp || new Date().toISOString() };
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.ACTIVITIES}/${docId}`,
    data: payload as unknown as Record<string, unknown>,
    merge: true,
  });
}

export async function clearActivitiesFromFirestore(activityIds: string[], targetStoreId?: string): Promise<void> {
  if (!activityIds || activityIds.length === 0) return;
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const cleanIds = activityIds.filter(id => Boolean(id && id.trim()));
  if (cleanIds.length === 0) return;

  const enqueueAll = async (reason?: string) => {
    const batchEntries = cleanIds.map(id => {
      const docId = toValidFirestoreDocId(id, 'ACT');
      return {
        op: 'delete' as const,
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.ACTIVITIES}/${docId}`,
        lastError: reason,
      };
    });
    await enqueuePendingWritesBatch(batchEntries, true);
  };

  if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
    await enqueueAll(
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'Device offline — queued locally'
        : 'Offline or quota cooldown'
    );
    return;
  }

  try {
    const user = await ensureAnonymousAuth();
    if (!user) {
      await enqueueAll(getLastCloudError() || 'Firebase Auth unavailable');
      return;
    }

    const chunks = chunkArray(cleanIds, 250);
    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const id of chunk) {
        const docId = toValidFirestoreDocId(id, 'ACT');
        const ref = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.ACTIVITIES, docId);
        batch.delete(ref);
      }
      await awaitWriteWithQuotaAndTimeout(batch.commit(), 25000);
      recordCloudWrite(chunk.length);
    }
    setLastCloudError(null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
    else setLastCloudError(`Clear activities failed: ${msg}`);
    await enqueueAll(msg);
  }
}

export async function savePurchaseToFirestore(purchase: SupplierPurchase, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(purchase.id || purchase.billNo, 'PUR');
  const basePayload = { ...purchase, updatedAt: purchase.updatedAt || new Date().toISOString() } as Record<string, unknown>;
  const payload = await offloadInlineFieldsToMedia(storeId, basePayload, [
    {
      field: 'invoiceImage',
      mediaIdField: 'invoiceImageMediaId',
      hashField: 'invoiceImageHash',
      mediaDocId: `${docId}_inv`,
    },
  ]);
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.PURCHASES}/${docId}`,
    data: payload,
    merge: true,
  });
}

export async function deletePurchaseFromFirestore(id: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(id, 'PUR');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.PURCHASES}/${docId}`,
  });
}

export async function saveDailyClosingToFirestore(record: DailyClosingRecord, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(record.id || record.date, 'DCL');
  const payload = { ...record, updatedAt: record.updatedAt || new Date().toISOString() };
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.DAILY_CLOSINGS}/${docId}`,
    data: payload as unknown as Record<string, unknown>,
    merge: true,
  });
}

export async function deleteDailyClosingFromFirestore(id: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(id, 'DCL');
  await executeDocWriteOrQueue({
    op: 'delete',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.DAILY_CLOSINGS}/${docId}`,
  });
}

export async function saveStockAdjustmentToFirestore(adj: StockAdjustment, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(adj.id, 'ADJ');
  const payload = { ...adj, updatedAt: adj.updatedAt || adj.adjustedAt || new Date().toISOString() };
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.STOCK_ADJUSTMENTS}/${docId}`,
    data: payload as unknown as Record<string, unknown>,
    merge: true,
  });
}

export async function saveSalesReturnToFirestore(ret: SalesReturnRecord, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const docId = toValidFirestoreDocId(ret.id || ret.returnNo, 'RET');
  const payload = { ...ret, updatedAt: ret.updatedAt || ret.returnDate || new Date().toISOString() };
  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.SALES_RETURNS}/${docId}`,
    data: payload as unknown as Record<string, unknown>,
    merge: true,
  });
}

export async function savePurchasesLedgerBatchToFirestore(
  entries: PurchaseLedgerEntry[],
  targetStoreId?: string
): Promise<void> {
  if (!entries || entries.length === 0) return;
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const now = new Date().toISOString();

  const buildQueued = (lastError?: string) =>
    entries.map(entry => {
      const docId = toValidFirestoreDocId(entry.id, 'PL');
      return {
        op: 'set' as const,
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.PURCHASES_LEDGER}/${docId}`,
        data: { ...entry, updatedAt: entry.updatedAt || now } as unknown as Record<string, unknown>,
        merge: true,
        lastError,
      };
    });

  if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
    await enqueuePendingWritesBatch(buildQueued('Offline or quota cooldown'), true);
    return;
  }

  try {
    const user = await ensureAnonymousAuth();
    if (!user) {
      await enqueuePendingWritesBatch(
        buildQueued(getLastCloudError() || 'Firebase Auth unavailable'),
        true
      );
      return;
    }

    const chunks = chunkArray(entries, 450);
    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const entry of chunk) {
        const docId = toValidFirestoreDocId(entry.id, 'PL');
        const ref = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.PURCHASES_LEDGER, docId);
        batch.set(ref, sanitizeForFirestore({ ...entry, updatedAt: entry.updatedAt || now }) as Record<string, unknown>, { merge: true });
      }
      await awaitWriteWithQuotaAndTimeout(batch.commit());
      recordCloudWrite(chunk.length);
    }
    setLastCloudError(null);
  } catch (err) {
    if (isFirestoreInternalAssertionError(err)) {
      recoverCorruptedFirestoreInstance().catch(() => {});
      await enqueuePendingWritesBatch(buildQueued('Cloud connection refreshed — queued for sync'), true);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
    else setLastCloudError(`Purchases ledger batch sync failed: ${msg}`);
    await enqueuePendingWritesBatch(buildQueued(msg), true);
  }
}

export async function saveImeiRecordsBatchToFirestore(
  records: ImeiRecord[],
  targetStoreId?: string
): Promise<void> {
  if (!records || records.length === 0) return;
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const now = new Date().toISOString();

  const buildQueued = (lastError?: string) =>
    records.map(rec => {
      const docId = toValidFirestoreDocId(rec.id || rec.imei, 'IMEI');
      return {
        op: 'set' as const,
        path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.IMEI_RECORDS}/${docId}`,
        data: { ...rec, updatedAt: rec.updatedAt || now } as unknown as Record<string, unknown>,
        merge: true,
        lastError,
      };
    });

  if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
    await enqueuePendingWritesBatch(buildQueued('Offline or quota cooldown'), true);
    return;
  }

  try {
    const user = await ensureAnonymousAuth();
    if (!user) {
      await enqueuePendingWritesBatch(
        buildQueued(getLastCloudError() || 'Firebase Auth unavailable'),
        true
      );
      return;
    }

    const chunks = chunkArray(records, 450);
    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const rec of chunk) {
        const docId = toValidFirestoreDocId(rec.id || rec.imei, 'IMEI');
        const ref = doc(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.IMEI_RECORDS, docId);
        batch.set(ref, sanitizeForFirestore({ ...rec, updatedAt: rec.updatedAt || now }) as Record<string, unknown>, { merge: true });
      }
      await awaitWriteWithQuotaAndTimeout(batch.commit());
      recordCloudWrite(chunk.length);
    }
    setLastCloudError(null);
  } catch (err) {
    if (isFirestoreInternalAssertionError(err)) {
      recoverCorruptedFirestoreInstance().catch(() => {});
      await enqueuePendingWritesBatch(buildQueued('Cloud connection refreshed — queued for sync'), true);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
    else setLastCloudError(`IMEI batch sync failed: ${msg}`);
    await enqueuePendingWritesBatch(buildQueued(msg), true);
  }
}

/**
 * Saves root configuration, settings, tombstones, and config timestamps ONLY to `/stores/{storeId}`.
 * Sub-collections are strictly single source of truth — NO record arrays are saved to the root doc.
 */
export async function saveRootConfigToFirestore(data: Partial<AppData>, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const now = new Date().toISOString();
  const configToSave: Record<string, unknown> = {
    backupVersion: CURRENT_BACKUP_VERSION,
    lastModified: now,
    storeId,
  };

  if (data.migrationDone !== undefined) configToSave.migrationDone = data.migrationDone;
  if (data.settings !== undefined) {
    const cleanSettings: Record<string, unknown> = { ...(data.settings as unknown as Record<string, unknown>) };
    const logoKeys = ['logo', 'shopLogo', 'invoiceLogo', 'loginPageLogo'] as const;
    const inlineLogos: Record<string, string> = {};
    const deletedLogoFields: string[] = [];
    for (const lk of logoKeys) {
      const val = cleanSettings[lk];
      if (typeof val === 'string' && val.startsWith('data:') && val.length > 2048) {
        inlineLogos[lk] = val;
        delete cleanSettings[lk];
        deletedLogoFields.push(lk);
      }
    }
    if (Object.keys(inlineLogos).length > 0) {
      const brandHash = computeMediaHash(
        Object.entries(inlineLogos)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}:${v}`)
          .join('|')
      );
      cleanSettings.brandLogosHash = brandHash;
      const uploadedHashes = getUploadedMediaHashesMap(storeId);
      if (uploadedHashes['BRAND_LOGOS'] !== brandHash) {
        uploadedHashes['BRAND_LOGOS'] = brandHash;
        saveUploadedMediaHashesMap(storeId, uploadedHashes);
        await executeDocWriteOrQueue({
          op: 'set',
          path: `${STORES_COLLECTION}/${storeId}/${SUB_COLLECTIONS.MEDIA}/BRAND_LOGOS`,
          data: {
            ...inlineLogos,
            brandLogosHash: brandHash,
            updatedAt: now,
          },
          merge: true,
        });
      }
      configToSave._deleteNestedSettingsFields = deletedLogoFields;
    }
    configToSave.settings = cleanSettings;
    configToSave.settingsUpdatedAt = data.settingsUpdatedAt || now;
  } else if (data.settingsUpdatedAt !== undefined) {
    configToSave.settingsUpdatedAt = data.settingsUpdatedAt;
  }

  if (data.categories !== undefined) {
    configToSave.categories = data.categories;
    configToSave.categoriesUpdatedAt = data.categoriesUpdatedAt || now;
  } else if (data.categoriesUpdatedAt !== undefined) {
    configToSave.categoriesUpdatedAt = data.categoriesUpdatedAt;
  }

  if (data.expenseCategories !== undefined) {
    configToSave.expenseCategories = data.expenseCategories;
    configToSave.expenseCategoriesUpdatedAt = data.expenseCategoriesUpdatedAt || now;
  } else if (data.expenseCategoriesUpdatedAt !== undefined) {
    configToSave.expenseCategoriesUpdatedAt = data.expenseCategoriesUpdatedAt;
  }

  if (data.onlineAccounts !== undefined) {
    configToSave.onlineAccounts = data.onlineAccounts;
    configToSave.onlineAccountsUpdatedAt = data.onlineAccountsUpdatedAt || now;
  } else if (data.onlineAccountsUpdatedAt !== undefined) {
    configToSave.onlineAccountsUpdatedAt = data.onlineAccountsUpdatedAt;
  }

  if (data.tabPreferences !== undefined) {
    configToSave.tabPreferences = data.tabPreferences;
    configToSave.tabPreferencesUpdatedAt = data.tabPreferencesUpdatedAt || now;
  } else if (data.tabPreferencesUpdatedAt !== undefined) {
    configToSave.tabPreferencesUpdatedAt = data.tabPreferencesUpdatedAt;
  }

  if (data.users !== undefined && data.users.length > 0) {
    configToSave.users = data.users;
    configToSave.usersUpdatedAt = data.usersUpdatedAt || now;
  } else if (data.usersUpdatedAt !== undefined) {
    configToSave.usersUpdatedAt = data.usersUpdatedAt;
  }

  if (data.deletedIds !== undefined) {
    const pruned = normalizeDeletedIds({ deletedIds: data.deletedIds, deletedInventoryIds: data.deletedInventoryIds });
    configToSave.deletedIds = pruned;
    configToSave.deletedInventoryIds = (pruned.inventory || []).map(t => t.id);
  } else if (data.deletedInventoryIds !== undefined) {
    configToSave.deletedInventoryIds = data.deletedInventoryIds;
  }

  if (data.currentRole !== undefined) configToSave.currentRole = data.currentRole;

  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${storeId}`,
    data: configToSave,
    merge: true,
  });
}

// ==================== INCREMENTAL REAL-TIME LISTENERS ====================

export interface CollectionDeltaEvent {
  collection: SyncCollectionKey;
  upserts: Array<{ docId: string; item: Record<string, unknown> }>;
  removals: string[];
}

export function subscribeToStoreRootConfig(
  targetStoreId: string,
  onUpdate: (updatedRoot: Partial<AppData>) => void
): () => void {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  let active = true;
  let unsub: (() => void) | null = null;
  let attachInFlight = false;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;

  const detachRoot = () => {
    if (unsub) {
      try {
        unsub();
      } catch {
        // ignore
      }
      unsub = null;
    }
  };

  const attachRootListener = () => {
    if (!active || unsub || attachInFlight || getQuotaExceededFlag()) return;
    attachInFlight = true;
    const rootDocRef = doc(db, STORES_COLLECTION, storeId);
    ensureAnonymousAuth()
      .then((user) => {
        attachInFlight = false;
        if (!active || !user || unsub || getQuotaExceededFlag()) return;
        unsub = onSnapshot(
          rootDocRef,
          (docSnap) => {
            if (docSnap.metadata.hasPendingWrites) return;
            if (!docSnap.metadata.fromCache) {
              recordCloudRead(1);
            }
            if (!docSnap.exists()) return;

            const rootData = docSnap.data() as Record<string, unknown>;
            const patch: Partial<AppData> = {
              lastModified: typeof rootData.lastModified === 'string' ? rootData.lastModified : undefined,
              migrationDone: typeof rootData.migrationDone === 'boolean' ? rootData.migrationDone : undefined,
              settingsUpdatedAt: typeof rootData.settingsUpdatedAt === 'string' ? rootData.settingsUpdatedAt : undefined,
              categoriesUpdatedAt: typeof rootData.categoriesUpdatedAt === 'string' ? rootData.categoriesUpdatedAt : undefined,
              expenseCategoriesUpdatedAt: typeof rootData.expenseCategoriesUpdatedAt === 'string' ? rootData.expenseCategoriesUpdatedAt : undefined,
              onlineAccountsUpdatedAt: typeof rootData.onlineAccountsUpdatedAt === 'string' ? rootData.onlineAccountsUpdatedAt : undefined,
              tabPreferencesUpdatedAt: typeof rootData.tabPreferencesUpdatedAt === 'string' ? rootData.tabPreferencesUpdatedAt : undefined,
              usersUpdatedAt: typeof rootData.usersUpdatedAt === 'string' ? rootData.usersUpdatedAt : undefined,
            };

            if (rootData.settings !== undefined) patch.settings = rootData.settings as ShopSettings;
            if (rootData.categories !== undefined) {
              patch.categories = Array.isArray(rootData.categories)
                ? normalizeCategoriesList(rootData.categories)
                : [];
            }
            if (rootData.expenseCategories !== undefined) patch.expenseCategories = rootData.expenseCategories as string[];
            if (rootData.onlineAccounts !== undefined) patch.onlineAccounts = rootData.onlineAccounts as OnlineAccount[];
            if (rootData.tabPreferences !== undefined) patch.tabPreferences = rootData.tabPreferences as TabPreferences;
            if (rootData.users !== undefined) patch.users = rootData.users as UserAccount[];
            if (rootData.deletedIds !== undefined || rootData.deletedInventoryIds !== undefined) {
              const norm = normalizeDeletedIds(rootData as Partial<AppData>);
              patch.deletedIds = norm;
              patch.deletedInventoryIds = (norm.inventory || []).map(t => t.id);
            }

            onUpdate(patch);
          },
          (err) => {
            detachRoot();
            if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'read');
            else if (isFirestoreInternalAssertionError(err)) {
              recoverCorruptedFirestoreInstance().catch(() => {});
            } else {
              setLastCloudError(`Root config listener error: ${err.message}`);
            }
            console.warn(`Real-time root config subscription warning for store [${storeId}]:`, err);
          }
        );
      })
      .catch(() => {
        attachInFlight = false;
      });
  };

  attachRootListener();
  const unsubQuota = subscribeQuotaState((exceeded) => {
    if (!exceeded) attachRootListener();
  });
  const unsubReset = subscribeFirestoreReset(() => {
    detachRoot();
    if (!active) return;
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      resetTimer = null;
      attachRootListener();
    }, 1500);
  });

  return () => {
    active = false;
    if (resetTimer) clearTimeout(resetTimer);
    unsubQuota();
    unsubReset();
    detachRoot();
  };
}

export function subscribeToStoreFullData(
  targetStoreId: string,
  callbacks: {
    onRootConfig: (patch: Partial<AppData>) => void;
    onCollectionDelta: (delta: CollectionDeltaEvent) => void;
  }
): () => void {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const unsubs: (() => void)[] = [];
  let active = true;

  // 1. Root Config & Tombstones Listener
  unsubs.push(subscribeToStoreRootConfig(storeId, callbacks.onRootConfig));

  // 2. Sub-collections incremental listeners using monotonic delta cursor (NEVER unbounded colRef!)
  // Note: Audit activity logs are intentionally excluded from real-time listeners to avoid unnecessary daily reads.
  const subCollectionSpecs: Array<{ subCol: string; key: SyncCollectionKey }> = [
    { subCol: SUB_COLLECTIONS.INVENTORY, key: 'inventory' },
    { subCol: SUB_COLLECTIONS.SALES, key: 'sales' },
    { subCol: SUB_COLLECTIONS.KHATA, key: 'khata' },
    { subCol: SUB_COLLECTIONS.EXPENSES, key: 'expenses' },
    { subCol: SUB_COLLECTIONS.PURCHASES, key: 'supplierPurchases' },
    { subCol: SUB_COLLECTIONS.DAILY_CLOSINGS, key: 'dailyClosings' },
    { subCol: SUB_COLLECTIONS.SALES_RETURNS, key: 'salesReturns' },
    { subCol: SUB_COLLECTIONS.STOCK_ADJUSTMENTS, key: 'stockAdjustments' },
    { subCol: SUB_COLLECTIONS.PURCHASES_LEDGER, key: 'purchasesLedger' },
    { subCol: SUB_COLLECTIONS.IMEI_RECORDS, key: 'imeiRecords' },
  ];

  let subListenersAttached = false;
  let attachInFlight = false;
  let reattachTimer: ReturnType<typeof setTimeout> | null = null;

  const detachSubListeners = () => {
    subListenersAttached = false;
    unsubs.slice(1).forEach(u => {
      try {
        u();
      } catch {
        // ignore
      }
    });
    unsubs.length = 1;
  };

  const attachSubListeners = () => {
    if (!active || subListenersAttached || attachInFlight || getQuotaExceededFlag()) return;
    attachInFlight = true;
    const waitForPendingInit = inFlightCloudSyncByStore.get(storeId) || Promise.resolve();
    waitForPendingInit
      .catch(() => {})
      .then(() => hydrateSyncBaselineFromIDB(storeId))
      .then(async (hydratedCursor) => {
        if (!hydratedCursor && !getDeltaCursorIso(storeId)) {
          // Last-resort check against persistent IndexedDB records before falling back to a default window
          const idbData = await loadFromIndexedDB(storeId).catch(() => null);
          const derived = idbData ? deriveCursorFromLocalData(idbData) : null;
          if (derived) {
            setStoreSyncBaselineIso(storeId, derived);
          }
        }
        return ensureAnonymousAuth();
      })
      .then((user) => {
        attachInFlight = false;
        if (!active || !user || subListenersAttached || getQuotaExceededFlag()) return;
        subListenersAttached = true;

        // Guarantee a bounded incremental cursor with overlap so clock skew never skips docs
        let deltaCursor = getDeltaCursorIso(storeId);
        if (!deltaCursor) {
          deltaCursor = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
          setStoreSyncBaselineIso(storeId, deltaCursor);
        }

        for (const { subCol, key } of subCollectionSpecs) {
          try {
            const colRef = collection(db, STORES_COLLECTION, storeId, subCol);
            const qRef = query(colRef, where('updatedAt', '>', deltaCursor));

            const unsub = onSnapshot(
              qRef,
              (snapshot) => {
                if (snapshot.metadata.hasPendingWrites) return;

                const upserts: Array<{ docId: string; item: Record<string, unknown> }> = [];
                const removals: string[] = [];
                let serverReadUnits = 0;
                let highestDocUpdatedAtMs = 0;

                snapshot.docChanges().forEach((change) => {
                  if (change.doc.metadata.hasPendingWrites) return;
                  const docData = change.doc.data() as Record<string, unknown>;
                  const rawDocUpdMs = parseTimeMs(typeof docData.updatedAt === 'string' ? docData.updatedAt : undefined);
                  const docUpdMs = rawDocUpdMs > 0 ? Math.min(rawDocUpdMs, Date.now() + 5_000) : 0;
                  if (docUpdMs > highestDocUpdatedAtMs) {
                    highestDocUpdatedAtMs = docUpdMs;
                  }
                  if (!change.doc.metadata.fromCache && (change.type === 'added' || change.type === 'modified')) {
                    serverReadUnits += estimateReadUnits(docData);
                  }
                  if (change.type === 'added' || change.type === 'modified') {
                    upserts.push({
                      docId: change.doc.id,
                      item: docData,
                    });
                  } else if (change.type === 'removed') {
                    removals.push(change.doc.id);
                  }
                });

                if (
                  !snapshot.metadata.fromCache &&
                  (typeof navigator === 'undefined' || navigator.onLine) &&
                  !getQuotaExceededFlag() &&
                  highestDocUpdatedAtMs > 0
                ) {
                  setStoreSyncBaselineIso(storeId, new Date(highestDocUpdatedAtMs).toISOString());
                }

                if (serverReadUnits > 0) {
                  recordCloudRead(serverReadUnits);
                }

                if (upserts.length > 0 || removals.length > 0) {
                  callbacks.onCollectionDelta({
                    collection: key,
                    upserts,
                    removals,
                  });
                }
              },
              (err) => {
                if (isQuotaError(err)) {
                  detachSubListeners();
                  setQuotaExceededFlag(true, err, 'read');
                } else if (isFirestoreInternalAssertionError(err)) {
                  detachSubListeners();
                  recoverCorruptedFirestoreInstance().catch(() => {});
                } else {
                  setLastCloudError(`Listener error (${subCol}): ${err.message}`);
                }
                console.warn(`${subCol} real-time sync notice [${storeId}]:`, err);
              }
            );

            unsubs.push(unsub);
          } catch (err) {
            console.warn(`${subCol} listener initialization error [${storeId}]:`, err);
          }
        }
      })
      .catch(() => {
        attachInFlight = false;
      });
  };

  const scheduleReattachSubListeners = (delayMs = 1500) => {
    if (!active) return;
    if (reattachTimer) clearTimeout(reattachTimer);
    reattachTimer = setTimeout(() => {
      reattachTimer = null;
      attachSubListeners();
    }, delayMs);
  };

  attachSubListeners();
  const unsubQuota = subscribeQuotaState((exceeded) => {
    if (!exceeded) scheduleReattachSubListeners(600);
  });
  const unsubReset = subscribeFirestoreReset(() => {
    detachSubListeners();
    scheduleReattachSubListeners(1500);
  });

  const handleOnlineReconnect = () => {
    if (!subListenersAttached) {
      scheduleReattachSubListeners(1200);
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnlineReconnect);
  }

  return () => {
    active = false;
    if (reattachTimer) clearTimeout(reattachTimer);
    unsubQuota();
    unsubReset();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnlineReconnect);
    }
    unsubs.forEach(unsub => {
      try {
        unsub();
      } catch {
        // ignore
      }
    });
  };
}

// ==================== USER ACCOUNTS PERSISTENCE ====================

export async function saveUserToFirestore(user: UserAccount, targetStoreId?: string): Promise<void> {
  const effectiveStoreId = toValidFirestoreDocId(
    targetStoreId || currentActiveStoreId || user.storeId || DEFAULT_STORE_ID,
    'STR'
  );
  const userDocId = toValidFirestoreDocId(user.id, 'USR');
  const userWithStore: UserAccount = {
    ...user,
    storeId: effectiveStoreId,
  };

  await executeDocWriteOrQueue({
    op: 'set',
    path: `users/${userDocId}`,
    data: userWithStore as unknown as Record<string, unknown>,
    merge: true,
  });

  await executeDocWriteOrQueue({
    op: 'set',
    path: `${STORES_COLLECTION}/${effectiveStoreId}/${SUB_COLLECTIONS.USERS}/${userDocId}`,
    data: userWithStore as unknown as Record<string, unknown>,
    merge: true,
  });

  // Also update root doc users array cleanly if root doc exists
  try {
    const authUser = await ensureAnonymousAuth();
    if (authUser && !getQuotaExceededFlag()) {
      const rootDocRef = doc(db, STORES_COLLECTION, effectiveStoreId);
      const rootSnap = await getDoc(rootDocRef);
      if (!rootSnap.metadata.fromCache) recordCloudRead(1);
      if (rootSnap.exists()) {
        const curUsers = (rootSnap.data()?.users as UserAccount[]) || [];
        const existingUser = curUsers.find(u => u.id === userWithStore.id);
        if (!existingUser || JSON.stringify(existingUser) !== JSON.stringify(userWithStore)) {
          const updated = existingUser
            ? curUsers.map(u => (u.id === userWithStore.id ? userWithStore : u))
            : [...curUsers, userWithStore];
          await saveRootConfigToFirestore(
            { users: updated, usersUpdatedAt: new Date().toISOString() },
            effectiveStoreId
          );
        }
      }
    }
  } catch (err) {
    if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
    console.warn('Root user list sync warning:', err);
  }
}

export async function deleteUserFromFirestore(userId: string, targetStoreId?: string): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const userDocId = toValidFirestoreDocId(userId, 'USR');

  await executeDocWriteOrQueue({
    op: 'delete',
    path: `users/${userDocId}`,
  });

  const storeIdsToCheck = Array.from(
    new Set([storeId, currentActiveStoreId, DEFAULT_STORE_ID])
  ).filter(Boolean);

  for (const sid of storeIdsToCheck) {
    const safeSid = toValidFirestoreDocId(sid, 'STR');
    await executeDocWriteOrQueue({
      op: 'delete',
      path: `${STORES_COLLECTION}/${safeSid}/${SUB_COLLECTIONS.USERS}/${userDocId}`,
    });

    try {
      const rootDocRef = doc(db, STORES_COLLECTION, safeSid);
      const rootSnap = await getDoc(rootDocRef).catch(() => null);
      if (rootSnap && rootSnap.exists()) {
        const curUsers = (rootSnap.data()?.users as UserAccount[]) || [];
        const updated = curUsers.filter(u => u.id !== userId);
        await saveRootConfigToFirestore(
          { users: updated, usersUpdatedAt: new Date().toISOString() },
          safeSid
        );
      }
    } catch {
      // ignore
    }
  }
}

export async function fetchLiveUsersFromFirestore(): Promise<UserAccount[]> {
  if (getQuotaExceededFlag()) return [];
  try {
    const authUser = await ensureAnonymousAuth();
    if (!authUser) return [];

    const usersMap = new Map<string, UserAccount>();
    const sid = toValidFirestoreDocId(currentActiveStoreId || DEFAULT_STORE_ID, 'STR');

    const handleReadErr = (err: unknown) => {
      if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'read');
      return null;
    };

    const [globalSnap, storeUsersSnap] = await Promise.all([
      getDocs(collection(db, 'users')).catch(handleReadErr),
      getDocs(collection(db, STORES_COLLECTION, sid, SUB_COLLECTIONS.USERS)).catch(handleReadErr),
    ]);

    if (globalSnap) {
      if (!globalSnap.metadata?.fromCache) recordCloudRead(Math.max(1, globalSnap.size));
      globalSnap.forEach(d => {
        const u = d.data() as UserAccount;
        if (u && u.id) {
          if (!u.storeId) u.storeId = u.role === 'admin' ? u.id : DEFAULT_STORE_ID;
          usersMap.set(u.id, u);
        }
      });
    }

    if (storeUsersSnap) {
      if (!storeUsersSnap.metadata?.fromCache) recordCloudRead(Math.max(1, storeUsersSnap.size));
      storeUsersSnap.forEach(d => {
        const u = d.data() as UserAccount;
        if (u && u.id && !usersMap.has(u.id)) {
          if (!u.storeId) u.storeId = sid;
          usersMap.set(u.id, u);
        }
      });
    }

    // Only read the full root store doc (which can include logos & tombstones) as a fallback if no users were found
    if (usersMap.size === 0 && !getQuotaExceededFlag()) {
      const rootSnap = await getDoc(doc(db, STORES_COLLECTION, sid)).catch(handleReadErr);
      if (rootSnap) {
        if (!rootSnap.metadata?.fromCache) recordCloudRead(1);
        if (rootSnap.exists()) {
          const rootUsers = (rootSnap.data()?.users as UserAccount[]) || [];
          rootUsers.forEach(u => {
            if (u && u.id && !usersMap.has(u.id)) {
              if (!u.storeId) u.storeId = sid;
              usersMap.set(u.id, u);
            }
          });
        }
      }
    }

    const deduplicatedMap = new Map<string, UserAccount>();
    const seenAdminEmails = new Set<string>();
    const sorted = Array.from(usersMap.values()).sort((a, b) => {
      if (a.role === 'admin' && b.role === 'admin') {
        const aScore = (a.is2faEnabled ? 2 : 0) + (a.totpSecret ? 1 : 0);
        const bScore = (b.is2faEnabled ? 2 : 0) + (b.totpSecret ? 1 : 0);
        return bScore - aScore;
      }
      return 0;
    });

    for (const u of sorted) {
      if (!u || !u.id) continue;
      if (u.role === 'admin') {
        const em = (u.email || '').toLowerCase().trim();
        if (seenAdminEmails.has(em)) continue;
        seenAdminEmails.add(em);
      }
      deduplicatedMap.set(u.id, u);
    }

    return Array.from(deduplicatedMap.values());
  } catch (err) {
    if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'read');
    console.warn('Failed to fetch live users from Firestore:', err);
    return [];
  }
}

// ==================== BULK WRITE (EXPLICIT RESTORE / CLEAR ONLY) ====================

export async function saveAppDataToFirestore(data: AppData, targetStoreId?: string): Promise<void> {
  if (getQuotaExceededFlag()) {
    throw new Error('Quota exceeded cooldown active');
  }
  const user = await ensureAnonymousAuth();
  if (!user) {
    throw new Error(getLastCloudError() || 'Firebase Anonymous Auth unavailable');
  }

  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');

  try {
    await saveRootConfigToFirestore(data, storeId);

    const writeSubCollection = async <T>(
      subCol: string,
      items: T[],
      idFn: (item: T) => string,
      prefix: string
    ) => {
      const now = new Date().toISOString();
      const chunks = chunkArray(items || [], 450);
      for (const chunk of chunks) {
        const batch = writeBatch(db);
        for (const item of chunk) {
          const ref = doc(db, STORES_COLLECTION, storeId, subCol, toValidFirestoreDocId(idFn(item), prefix));
          const payload =
            typeof item === 'object' && item !== null
              ? { ...(item as Record<string, unknown>), updatedAt: (item as Record<string, unknown>).updatedAt || now }
              : item;
          batch.set(ref, sanitizeForFirestore(payload) as Record<string, unknown>, { merge: true });
        }
        await awaitWriteWithQuotaAndTimeout(batch.commit());
        recordCloudWrite(chunk.length);
      }
    };

    await writeSubCollection(SUB_COLLECTIONS.INVENTORY, data.inventory || [], i => i.id, 'STK');
    await writeSubCollection(SUB_COLLECTIONS.SALES, data.sales || [], s => s.invNo, 'INV');
    await writeSubCollection(SUB_COLLECTIONS.KHATA, data.khata || [], k => k.id, 'KHT');
    await writeSubCollection(SUB_COLLECTIONS.EXPENSES, data.expenses || [], e => e.id, 'EXP');
    await writeSubCollection(SUB_COLLECTIONS.ACTIVITIES, (data.activities || []).slice(0, 200), a => a.id, 'ACT');
    await writeSubCollection(SUB_COLLECTIONS.PURCHASES, data.supplierPurchases || [], p => p.id || p.billNo, 'PUR');
    await writeSubCollection(SUB_COLLECTIONS.DAILY_CLOSINGS, data.dailyClosings || [], d => d.id || d.date, 'DCL');
    await writeSubCollection(SUB_COLLECTIONS.SALES_RETURNS, data.salesReturns || [], r => r.id || r.returnNo, 'RET');
    await writeSubCollection(SUB_COLLECTIONS.STOCK_ADJUSTMENTS, data.stockAdjustments || [], a => a.id, 'ADJ');
    await writeSubCollection(SUB_COLLECTIONS.PURCHASES_LEDGER, data.purchasesLedger || [], l => l.id, 'PL');
    await writeSubCollection(SUB_COLLECTIONS.IMEI_RECORDS, data.imeiRecords || [], r => r.id || r.imei, 'IMEI');
  } catch (error) {
    console.warn(`Firebase Firestore save notice for store [${storeId}]:`, error);
    if (isQuotaError(error)) {
      setQuotaExceededFlag(true, error, 'write');
      return;
    }
    if (
      error instanceof Error &&
      (error.message.includes('permission') || (error as { code?: string }).code === 'permission-denied')
    ) {
      handleFirestoreError(error, OperationType.WRITE, `${STORES_COLLECTION}/${storeId}`);
    }
    throw error;
  }
}

// ==================== SINGLE SOURCE OF TRUTH LOAD FROM FIRESTORE ====================

export interface CloudLoadResult {
  data: Partial<AppData> | null;
  fromServer: boolean;
  isFullSnapshot: boolean;
}

export async function loadAppDataFromFirestoreWithMeta(
  targetStoreId?: string,
  options?: {
    forceServer?: boolean;
    forceFullSync?: boolean;
    skipSubcollectionsIfRecentMs?: number;
    catchUpSinceIso?: string;
    lightCatchUpSinceIso?: string;
  }
): Promise<CloudLoadResult> {
  if (getQuotaExceededFlag()) return { data: null, fromServer: false, isFullSnapshot: false };
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');

  // Deduplicate concurrent cloud loads for the same store so listeners/callers don't double-read
  const existingInFlight = inFlightCloudSyncByStore.get(storeId) as Promise<CloudLoadResult> | undefined;
  if (
    existingInFlight &&
    !options?.forceFullSync &&
    !options?.forceServer &&
    !options?.catchUpSinceIso &&
    !options?.lightCatchUpSinceIso
  ) {
    return existingInFlight;
  }

  const runLoad = async (): Promise<CloudLoadResult> => {
    try {
      const authUser = await ensureAnonymousAuth();
      if (!authUser) return { data: null, fromServer: false, isFullSnapshot: false };

    const rootDocRef = doc(db, STORES_COLLECTION, storeId);
    let fromServer = false;
    let rootDocSnap: any;
    const preferServer = Boolean(options?.forceServer);

    if (preferServer) {
      try {
        rootDocSnap = await getDocFromServer(rootDocRef);
        fromServer = true;
        recordCloudRead(1);
      } catch (srvErr: any) {
        const code = srvErr?.code || '';
        if (code === 'permission-denied' || isQuotaError(srvErr)) {
          throw srvErr;
        }
        rootDocSnap = await getDoc(rootDocRef);
        fromServer = Boolean(rootDocSnap && rootDocSnap.metadata && !rootDocSnap.metadata.fromCache);
        if (fromServer) recordCloudRead(1);
      }
    } else {
      rootDocSnap = await getDoc(rootDocRef);
      fromServer = Boolean(rootDocSnap && rootDocSnap.metadata && !rootDocSnap.metadata.fromCache);
      if (fromServer) recordCloudRead(1);
    }

    if (!rootDocSnap.exists()) {
      return { data: null, fromServer, isFullSnapshot: false };
    }

    const rootData = rootDocSnap.data() as Record<string, unknown>;
    const normalizedDeleted = normalizeDeletedIds(rootData as Partial<AppData>);

    const rootUsers = (rootData.users as UserAccount[]) || [];
    const buildRootUsers = (extraSubUsers: UserAccount[] = []): UserAccount[] => {
      const usersMap = new Map<string, UserAccount>();
      rootUsers.forEach(u => u && u.id && usersMap.set(u.id, u));
      extraSubUsers.forEach(u => u && u.id && usersMap.set(u.id, u));
      const deduplicatedUsersMap = new Map<string, UserAccount>();
      const seenAdminEmails = new Set<string>();
      for (const u of usersMap.values()) {
        if (u.role === 'admin') {
          const em = (u.email || '').toLowerCase().trim();
          if (seenAdminEmails.has(em)) continue;
          seenAdminEmails.add(em);
        }
        deduplicatedUsersMap.set(u.id, u);
      }
      return Array.from(deduplicatedUsersMap.values());
    };

    const rootMetaPayload: Partial<AppData> = {
      backupVersion: CURRENT_BACKUP_VERSION,
      lastModified: typeof rootData.lastModified === 'string' ? rootData.lastModified : undefined,
      migrationDone: Boolean(rootData.migrationDone),
      settingsUpdatedAt: typeof rootData.settingsUpdatedAt === 'string' ? rootData.settingsUpdatedAt : undefined,
      categoriesUpdatedAt: typeof rootData.categoriesUpdatedAt === 'string' ? rootData.categoriesUpdatedAt : undefined,
      expenseCategoriesUpdatedAt: typeof rootData.expenseCategoriesUpdatedAt === 'string' ? rootData.expenseCategoriesUpdatedAt : undefined,
      onlineAccountsUpdatedAt: typeof rootData.onlineAccountsUpdatedAt === 'string' ? rootData.onlineAccountsUpdatedAt : undefined,
      tabPreferencesUpdatedAt: typeof rootData.tabPreferencesUpdatedAt === 'string' ? rootData.tabPreferencesUpdatedAt : undefined,
      usersUpdatedAt: typeof rootData.usersUpdatedAt === 'string' ? rootData.usersUpdatedAt : undefined,
      settings: (rootData.settings as ShopSettings) || defaultSettings,
      categories: Array.isArray(rootData.categories) ? normalizeCategoriesList(rootData.categories) : defaultCategories,
      expenseCategories: Array.isArray(rootData.expenseCategories) ? (rootData.expenseCategories as string[]) : defaultExpenseCategories,
      onlineAccounts: Array.isArray(rootData.onlineAccounts) ? (rootData.onlineAccounts as OnlineAccount[]) : defaultOnlineAccounts,
      tabPreferences: (rootData.tabPreferences as TabPreferences) || {},
      users: buildRootUsers(),
      currentRole: (rootData.currentRole as UserRole) || 'admin',
      currentUser: (rootData.currentUser as UserAccount) || undefined,
      deletedIds: normalizedDeleted,
      deletedInventoryIds: (normalizedDeleted.inventory || []).map(t => t.id),
    };

    const baselineIso = getStoreSyncBaselineIso(storeId);
    const baselineAgeMs = baselineIso ? Date.now() - parseTimeMs(baselineIso) : Infinity;
    if (
      !options?.forceFullSync &&
      !options?.catchUpSinceIso &&
      !options?.lightCatchUpSinceIso &&
      options?.skipSubcollectionsIfRecentMs &&
      baselineIso &&
      baselineAgeMs >= 0 &&
      baselineAgeMs < options.skipSubcollectionsIfRecentMs
    ) {
      if (currentPendingOps.length === 0) {
        setLastCloudError(null);
      }
      return { data: rootMetaPayload, fromServer, isFullSnapshot: false };
    }

    const baseCursor = options?.forceFullSync ? null : getDeltaCursorIso(storeId);
    let deltaCursor = baseCursor;
    if (options?.catchUpSinceIso && baseCursor) {
      deltaCursor =
        parseTimeMs(options.catchUpSinceIso) < parseTimeMs(baseCursor)
          ? options.catchUpSinceIso
          : baseCursor;
    } else if (options?.catchUpSinceIso && !baseCursor) {
      deltaCursor = null; // no baseline yet: do full snapshot once
    }

    // Light cursor applies ONLY to text-heavy collections (sales, returns, expenses, closings, ledger, imei, adjustments, activities)
    // while photo-heavy collections (inventory, khata, supplierPurchases) stay strictly on deltaCursor to protect daily Read Units
    let lightCursor = deltaCursor;
    if (options?.lightCatchUpSinceIso && lightCursor) {
      if (parseTimeMs(options.lightCatchUpSinceIso) < parseTimeMs(lightCursor)) {
        lightCursor = options.lightCatchUpSinceIso;
      }
    }
    const isFullSnapshot = !deltaCursor;

    const emptySnap = { docs: [], forEach: () => {}, metadata: { fromCache: true } } as any;
    const fetchSubSnap = async (qOrRef: any, allowEmptyFallback = false) => {
      try {
        const snap = preferServer ? await getDocsFromServer(qOrRef) : await getDocs(qOrRef);
        return snap;
      } catch (err: any) {
        const code = err?.code || '';
        if (code === 'permission-denied' || isQuotaError(err)) {
          throw err;
        }
        fromServer = false;
        try {
          return await getDocs(qOrRef);
        } catch {
          return allowEmptyFallback ? emptySnap : null;
        }
      }
    };

    const heavySubQuery = (subCol: string) => {
      const colRef = collection(db, STORES_COLLECTION, storeId, subCol);
      return deltaCursor ? query(colRef, where('updatedAt', '>=', deltaCursor)) : colRef;
    };

    const lightSubQuery = (subCol: string) => {
      const colRef = collection(db, STORES_COLLECTION, storeId, subCol);
      return lightCursor ? query(colRef, where('updatedAt', '>=', lightCursor)) : colRef;
    };

    const activitiesQuery = lightCursor
      ? query(
          collection(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.ACTIVITIES),
          where('updatedAt', '>=', lightCursor),
          limit(30)
        )
      : query(
          collection(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.ACTIVITIES),
          orderBy('timestamp', 'desc'),
          limit(30)
        );

    const [
      salesSnap,
      invSnap,
      khataSnap,
      expSnap,
      actSnap,
      usersSnap,
      purSnap,
      closingSnap,
      returnsSnap,
      adjSnap,
      ledgerSnap,
      imeiSnap,
    ] = await Promise.all([
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.SALES)),
      fetchSubSnap(heavySubQuery(SUB_COLLECTIONS.INVENTORY)),
      fetchSubSnap(heavySubQuery(SUB_COLLECTIONS.KHATA)),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.EXPENSES)),
      fetchSubSnap(activitiesQuery).catch(() =>
        fetchSubSnap(
          query(collection(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.ACTIVITIES), limit(25)),
          true
        )
      ),
      isFullSnapshot
        ? fetchSubSnap(collection(db, STORES_COLLECTION, storeId, SUB_COLLECTIONS.USERS), true)
        : Promise.resolve(null),
      fetchSubSnap(heavySubQuery(SUB_COLLECTIONS.PURCHASES), true),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.DAILY_CLOSINGS), true),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.SALES_RETURNS), true),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.STOCK_ADJUSTMENTS), true),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.PURCHASES_LEDGER), true),
      fetchSubSnap(lightSubQuery(SUB_COLLECTIONS.IMEI_RECORDS), true),
    ]);

    let anySubFromServer = false;
    let maxServerDocMs = 0;
    const readSubCollection = <T>(
      snap: any,
      key: SyncCollectionKey,
      idFn: (item: T) => string | undefined,
      timeFn: (item: T) => string | undefined
    ): T[] => {
      const tombstones = normalizedDeleted[key] || [];
      const arr: T[] = [];
      if (snap && typeof snap.forEach === 'function') {
        let readUnits = 0;
        const snapFromServer = snap.metadata ? !snap.metadata.fromCache : false;
        if (snapFromServer) anySubFromServer = true;
        snap.forEach((docSnap: any) => {
          const item = docSnap.data() as T;
          readUnits += estimateReadUnits(item);
          const id = idFn(item) || docSnap.id;
          const timeStr = timeFn(item);
          if (snapFromServer && key !== 'activities') {
            const ts = parseTimeMs(timeStr);
            if (ts > 0) {
              const clamped = Math.min(ts, Date.now() + 5_000);
              if (clamped > maxServerDocMs) maxServerDocMs = clamped;
            }
          }
          if (!isItemTombstoned(id, timeStr, tombstones)) {
            arr.push(item);
          }
        });
        if (snapFromServer && (readUnits > 0 || fromServer)) {
          recordCloudRead(Math.max(1, readUnits));
        }
      }
      return arr;
    };

    const sales = readSubCollection<SaleRecord>(salesSnap, 'sales', s => s.invNo, s => s.updatedAt || s.date)
      .sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

    const inventory = readSubCollection<InventoryItem>(invSnap, 'inventory', i => i.id, i => i.updatedAt || i.createdAt);

    const khata = readSubCollection<KhataCustomer>(khataSnap, 'khata', k => k.id, k => k.updatedAt || k.lastUpdated);

    const expenses = readSubCollection<ExpenseItem>(expSnap, 'expenses', e => e.id, e => e.updatedAt || e.date)
      .sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

    const activities = readSubCollection<ActivityLog>(actSnap, 'activities', a => a.id, a => a.updatedAt || a.timestamp);

    const supplierPurchases = readSubCollection<SupplierPurchase>(
      purSnap,
      'supplierPurchases',
      p => p.id || p.billNo,
      p => p.updatedAt || p.reversedAt || p.date
    ).sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

    const dailyClosings = readSubCollection<DailyClosingRecord>(
      closingSnap,
      'dailyClosings',
      d => d.id || d.date,
      d => d.updatedAt || d.createdAt || d.date
    ).sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

    const salesReturns = readSubCollection<SalesReturnRecord>(
      returnsSnap,
      'salesReturns',
      r => r.returnNo || r.id,
      r => r.updatedAt || r.returnDate
    ).sort((a, b) => parseTimeMs(b.returnDate) - parseTimeMs(a.returnDate));

    const stockAdjustments = readSubCollection<StockAdjustment>(
      adjSnap,
      'stockAdjustments',
      a => a.id,
      a => a.updatedAt || a.adjustedAt
    ).sort((a, b) => parseTimeMs(b.adjustedAt) - parseTimeMs(a.adjustedAt));

    const purchasesLedger = readSubCollection<PurchaseLedgerEntry>(
      ledgerSnap,
      'purchasesLedger',
      l => l.id,
      l => l.updatedAt || l.date
    ).sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

    const imeiRecords = readSubCollection<ImeiRecord>(
      imeiSnap,
      'imeiRecords',
      r => r.id || r.imei,
      r => r.updatedAt || r.createdAt
    );

    const subUsers: UserAccount[] = [];
    if (usersSnap && usersSnap.docs) {
      if (!usersSnap.metadata?.fromCache && usersSnap.size > 0) {
        recordCloudRead(usersSnap.size);
      }
      usersSnap.forEach((docSnap: any) => subUsers.push(docSnap.data() as UserAccount));
    }

    const assembledData: AppData = {
      ...(rootMetaPayload as AppData),
      users: buildRootUsers(subUsers),
      dailyClosings,
      imeiRecords,
      stockAdjustments,
      purchasesLedger,
      supplierPurchases,
      salesReturns,
      inventory,
      sales,
      khata,
      expenses,
      activities,
    };

    if (fromServer || anySubFromServer) {
      fromServer = true;
      writePersistedLastParityAt(storeId, Date.now());
      if (maxServerDocMs > 0) {
        setStoreSyncBaselineIso(storeId, new Date(maxServerDocMs).toISOString());
      } else if (isFullSnapshot) {
        setStoreSyncBaselineIso(storeId, new Date(Math.max(0, Date.now() - 15_000)).toISOString());
      }
      if (isFullSnapshot) {
        markParityV2Done(storeId).catch(() => {});
      }
    }

    if (currentPendingOps.length === 0) {
      setLastCloudError(null);
    }
    return { data: assembledData, fromServer, isFullSnapshot };
  } catch (error) {
    console.warn(`Firebase Firestore load notice for store [${storeId}]:`, error);
    if (isQuotaError(error)) {
      setQuotaExceededFlag(true, error, 'read');
      return { data: null, fromServer: false, isFullSnapshot: false };
    }
    const errMsg = error instanceof Error ? error.message : String(error);
    setLastCloudError(`Cloud load failed: ${errMsg}`);
    if (
      error instanceof Error &&
      (error.message.includes('permission') || (error as { code?: string }).code === 'permission-denied')
    ) {
      handleFirestoreError(error, OperationType.GET, `${STORES_COLLECTION}/${storeId}`);
    }
    return { data: null, fromServer: false, isFullSnapshot: false };
  }
  };

  const promise = runLoad();
  inFlightCloudSyncByStore.set(storeId, promise);
  try {
    return await promise;
  } finally {
    if (inFlightCloudSyncByStore.get(storeId) === promise) {
      inFlightCloudSyncByStore.delete(storeId);
    }
  }
}

export async function loadAppDataFromFirestore(
  targetStoreId?: string,
  options?: { forceServer?: boolean; forceFullSync?: boolean }
): Promise<AppData | null> {
  const res = await loadAppDataFromFirestoreWithMeta(targetStoreId, options);
  return res.data ? (res.data as AppData) : null;
}

async function loadAppDataFromLegacyFirestore(): Promise<Partial<AppData> | null> {
  if (getQuotaExceededFlag()) return null;
  try {
    const authUser = await ensureAnonymousAuth();
    if (!authUser) return null;

    const rootDocRef = doc(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID);
    const rootDocSnap = await getDoc(rootDocRef);
    if (!rootDocSnap.exists()) return null;
    const rootData = rootDocSnap.data() as Record<string, unknown>;

    const [
      salesSnap,
      invSnap,
      khataSnap,
      expSnap,
      actSnap,
      usersSnap,
      purSnap,
      ledgerSnap,
      imeiSnap,
    ] = await Promise.all([
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.SALES)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.INVENTORY)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.KHATA)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.EXPENSES)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.ACTIVITIES)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.USERS)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.PURCHASES)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.PURCHASES_LEDGER)).catch(() => null),
      getDocs(collection(db, LEGACY_FIRESTORE_COLLECTION, DEFAULT_STORE_ID, SUB_COLLECTIONS.IMEI_RECORDS)).catch(() => null),
    ]);

    const readSnap = <T>(snap: any, fallbackArr: T[] = []): T[] => {
      const list: T[] = [...(Array.isArray(fallbackArr) ? fallbackArr : [])];
      if (snap && typeof snap.forEach === 'function') {
        snap.forEach((d: any) => list.push(d.data()));
      }
      return list;
    };

    return {
      settings: (rootData.settings as ShopSettings) || undefined,
      categories: Array.isArray(rootData.categories) ? cleanCategories(rootData.categories) : undefined,
      expenseCategories: Array.isArray(rootData.expenseCategories) ? (rootData.expenseCategories as string[]) : undefined,
      onlineAccounts: Array.isArray(rootData.onlineAccounts) ? (rootData.onlineAccounts as OnlineAccount[]) : undefined,
      dailyClosings: (rootData.dailyClosings as DailyClosingRecord[]) || [],
      imeiRecords: readSnap<ImeiRecord>(imeiSnap, (rootData.imeiRecords as ImeiRecord[]) || []),
      stockAdjustments: (rootData.stockAdjustments as StockAdjustment[]) || [],
      purchasesLedger: readSnap<PurchaseLedgerEntry>(ledgerSnap, (rootData.purchasesLedger as PurchaseLedgerEntry[]) || []),
      supplierPurchases: readSnap<SupplierPurchase>(purSnap, (rootData.supplierPurchases as SupplierPurchase[]) || []),
      salesReturns: (rootData.salesReturns as SalesReturnRecord[]) || [],
      users: readSnap<UserAccount>(usersSnap, (rootData.users as UserAccount[]) || []),
      inventory: readSnap<InventoryItem>(invSnap, (rootData.inventory as InventoryItem[]) || []),
      sales: readSnap<SaleRecord>(salesSnap, (rootData.sales as SaleRecord[]) || []),
      khata: readSnap<KhataCustomer>(khataSnap, (rootData.khata as KhataCustomer[]) || []),
      expenses: readSnap<ExpenseItem>(expSnap, (rootData.expenses as ExpenseItem[]) || []),
      activities: readSnap<ActivityLog>(actSnap, (rootData.activities as ActivityLog[]) || []),
      deletedIds: normalizeDeletedIds(rootData as Partial<AppData>),
    };
  } catch {
    return null;
  }
}

/**
 * ONE-TIME migration:
 * 1) Automatically downloads a JSON backup of all current local data first.
 * 2) Reads old arrays on root doc `/stores/{storeId}` and legacy `/pos_data/main_store`.
 * 3) Copies missing records into sub-collections (respecting tombstones).
 * 4) Sets `migrationDone: true` on `/stores/{storeId}`.
 */
export async function runOneTimeSubcollectionMigration(
  currentLocalData: AppData,
  remoteData: Partial<AppData> | null,
  targetStoreId?: string
): Promise<AppData | null> {
  if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) return null;
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const localMigrationKey = `${MIGRATION_DONE_PREFIX}${storeId}`;
  try {
    if (localStorage.getItem(localMigrationKey) === '1') {
      return null;
    }
  } catch {
    // ignore
  }

  try {
    const authUser = await ensureAnonymousAuth();
    if (!authUser) return null;

    const rootDocRef = doc(db, STORES_COLLECTION, storeId);
    const rootSnap = await getDoc(rootDocRef);
    if (!rootSnap.metadata.fromCache) recordCloudRead(1);
    const rootData = rootSnap.exists() ? (rootSnap.data() as Record<string, unknown>) : null;
    if (rootData?.migrationDone === true) {
      try {
        localStorage.setItem(localMigrationKey, '1');
      } catch {
        // ignore
      }
      return null;
    }

    const oldRootArrays: Partial<AppData> = rootData
      ? {
          inventory: Array.isArray(rootData.inventory) ? (rootData.inventory as InventoryItem[]) : [],
          sales: Array.isArray(rootData.sales) ? (rootData.sales as SaleRecord[]) : [],
          khata: Array.isArray(rootData.khata) ? (rootData.khata as KhataCustomer[]) : [],
          expenses: Array.isArray(rootData.expenses) ? (rootData.expenses as ExpenseItem[]) : [],
          supplierPurchases: Array.isArray(rootData.supplierPurchases) ? (rootData.supplierPurchases as SupplierPurchase[]) : [],
          purchasesLedger: Array.isArray(rootData.purchasesLedger) ? (rootData.purchasesLedger as PurchaseLedgerEntry[]) : [],
          imeiRecords: Array.isArray(rootData.imeiRecords) ? (rootData.imeiRecords as ImeiRecord[]) : [],
          salesReturns: Array.isArray(rootData.salesReturns) ? (rootData.salesReturns as SalesReturnRecord[]) : [],
          stockAdjustments: Array.isArray(rootData.stockAdjustments) ? (rootData.stockAdjustments as StockAdjustment[]) : [],
          dailyClosings: Array.isArray(rootData.dailyClosings) ? (rootData.dailyClosings as DailyClosingRecord[]) : [],
          activities: Array.isArray(rootData.activities) ? (rootData.activities as ActivityLog[]) : [],
        }
      : {};

    const legacyData = await loadAppDataFromLegacyFirestore();

    const hasOldDataToMigrate =
      Object.values(oldRootArrays).some(arr => Array.isArray(arr) && arr.length > 0) ||
      Boolean(
        legacyData &&
          ((legacyData.inventory?.length || 0) > 0 ||
            (legacyData.sales?.length || 0) > 0 ||
            (legacyData.khata?.length || 0) > 0 ||
            (legacyData.expenses?.length || 0) > 0 ||
            (legacyData.supplierPurchases?.length || 0) > 0)
      );

    if (!hasOldDataToMigrate) {
      if (rootSnap.exists()) {
        await awaitWriteWithQuotaAndTimeout(setDoc(rootDocRef, { migrationDone: true }, { merge: true }));
        recordCloudWrite(1);
      }
      try {
        localStorage.setItem(localMigrationKey, '1');
      } catch {
        // ignore
      }
      return null;
    }

    // (a) Download JSON backup of current local data AT MOST ONCE before migration if non-empty
    const preMigrationBackupKey = `MOBILE_POS_PRE_MIGRATION_BACKUP_DONE_${storeId}`;
    let alreadyDownloadedPreMigration = false;
    try {
      alreadyDownloadedPreMigration = Boolean(localStorage.getItem(preMigrationBackupKey));
    } catch {
      alreadyDownloadedPreMigration = false;
    }

    const hasLocalRecords =
      (currentLocalData.inventory?.length || 0) > 0 ||
      (currentLocalData.sales?.length || 0) > 0 ||
      (currentLocalData.khata?.length || 0) > 0 ||
      (currentLocalData.expenses?.length || 0) > 0 ||
      (currentLocalData.supplierPurchases?.length || 0) > 0;
    if (hasLocalRecords && !alreadyDownloadedPreMigration) {
      try {
        localStorage.setItem(preMigrationBackupKey, new Date().toISOString());
      } catch {
        // ignore
      }
      downloadJsonBackup(currentLocalData, 'pre_migration_backup_');
    }

    // Merge old arrays & legacy into current data while strictly respecting tombstones
    let baseData = remoteData ? mergeAppData(currentLocalData, remoteData) : currentLocalData;
    const mergedTombstones = mergeDeletedIds(baseData, legacyData || undefined);

    const copyMissing = async <T>(
      candidates: T[],
      existing: T[],
      subCol: string,
      key: SyncCollectionKey,
      idFn: (item: T) => string | undefined,
      timeFn: (item: T) => string | undefined,
      prefix: string
    ): Promise<T[]> => {
      const existingIds = new Set(existing.map(x => idFn(x)).filter(Boolean) as string[]);
      const tombstones = mergedTombstones.deletedIds[key] || [];
      const missing: T[] = [];
      for (const item of candidates) {
        const id = idFn(item);
        if (!id || existingIds.has(id)) continue;
        if (isItemTombstoned(id, timeFn(item), tombstones)) continue;
        existingIds.add(id);
        missing.push(item);
      }
      if (missing.length > 0) {
        const chunks = chunkArray(missing, 450);
        for (const chunk of chunks) {
          const batch = writeBatch(db);
          for (const item of chunk) {
            const ref = doc(db, STORES_COLLECTION, storeId, subCol, toValidFirestoreDocId(idFn(item), prefix));
            batch.set(ref, sanitizeForFirestore(item) as Record<string, unknown>, { merge: true });
          }
          await awaitWriteWithQuotaAndTimeout(batch.commit());
          recordCloudWrite(chunk.length);
        }
      }
      return [...existing, ...missing];
    };

    const nextInv = await copyMissing(
      [...(oldRootArrays.inventory || []), ...(legacyData?.inventory || [])],
      baseData.inventory || [],
      SUB_COLLECTIONS.INVENTORY,
      'inventory',
      i => i.id,
      i => i.updatedAt || i.createdAt,
      'STK'
    );
    const nextSales = await copyMissing(
      [...(oldRootArrays.sales || []), ...(legacyData?.sales || [])],
      baseData.sales || [],
      SUB_COLLECTIONS.SALES,
      'sales',
      s => s.invNo,
      s => s.updatedAt || s.date,
      'INV'
    );
    const nextKhata = await copyMissing(
      [...(oldRootArrays.khata || []), ...(legacyData?.khata || [])],
      baseData.khata || [],
      SUB_COLLECTIONS.KHATA,
      'khata',
      k => k.id,
      k => k.updatedAt || k.lastUpdated,
      'KHT'
    );
    const nextExpenses = await copyMissing(
      [...(oldRootArrays.expenses || []), ...(legacyData?.expenses || [])],
      baseData.expenses || [],
      SUB_COLLECTIONS.EXPENSES,
      'expenses',
      e => e.id,
      e => e.updatedAt || e.date,
      'EXP'
    );
    const nextPurchases = await copyMissing(
      [...(oldRootArrays.supplierPurchases || []), ...(legacyData?.supplierPurchases || [])],
      baseData.supplierPurchases || [],
      SUB_COLLECTIONS.PURCHASES,
      'supplierPurchases',
      p => p.id || p.billNo,
      p => p.updatedAt || p.reversedAt || p.date,
      'PUR'
    );
    const nextClosings = await copyMissing(
      [...(oldRootArrays.dailyClosings || []), ...(legacyData?.dailyClosings || [])],
      baseData.dailyClosings || [],
      SUB_COLLECTIONS.DAILY_CLOSINGS,
      'dailyClosings',
      d => d.id || d.date,
      d => d.updatedAt || d.createdAt || d.date,
      'DCL'
    );
    const nextReturns = await copyMissing(
      [...(oldRootArrays.salesReturns || []), ...(legacyData?.salesReturns || [])],
      baseData.salesReturns || [],
      SUB_COLLECTIONS.SALES_RETURNS,
      'salesReturns',
      r => r.id || r.returnNo,
      r => r.updatedAt || r.returnDate,
      'RET'
    );
    const nextAdj = await copyMissing(
      [...(oldRootArrays.stockAdjustments || []), ...(legacyData?.stockAdjustments || [])],
      baseData.stockAdjustments || [],
      SUB_COLLECTIONS.STOCK_ADJUSTMENTS,
      'stockAdjustments',
      a => a.id,
      a => a.updatedAt || a.adjustedAt,
      'ADJ'
    );
    const nextLedger = await copyMissing(
      [...(oldRootArrays.purchasesLedger || []), ...(legacyData?.purchasesLedger || [])],
      baseData.purchasesLedger || [],
      SUB_COLLECTIONS.PURCHASES_LEDGER,
      'purchasesLedger',
      l => l.id,
      l => l.updatedAt || l.date,
      'PL'
    );
    const nextImei = await copyMissing(
      [...(oldRootArrays.imeiRecords || []), ...(legacyData?.imeiRecords || [])],
      baseData.imeiRecords || [],
      SUB_COLLECTIONS.IMEI_RECORDS,
      'imeiRecords',
      r => r.id || r.imei,
      r => r.updatedAt || r.createdAt,
      'IMEI'
    );

    await awaitWriteWithQuotaAndTimeout(setDoc(rootDocRef, { migrationDone: true }, { merge: true }));
    recordCloudWrite(1);
    try {
      localStorage.setItem(localMigrationKey, '1');
    } catch {
      // ignore
    }

    return {
      ...baseData,
      migrationDone: true,
      deletedIds: mergedTombstones.deletedIds,
      deletedInventoryIds: mergedTombstones.deletedInventoryIds,
      inventory: nextInv,
      sales: nextSales,
      khata: nextKhata,
      expenses: nextExpenses,
      supplierPurchases: nextPurchases,
      dailyClosings: nextClosings,
      salesReturns: nextReturns,
      stockAdjustments: nextAdj,
      purchasesLedger: nextLedger,
      imeiRecords: nextImei,
    };
  } catch (err) {
    console.warn('One-time subcollection migration notice:', err);
    return null;
  }
}

// ==================== TINY SYNCHRONOUS OFFLINE SALE JOURNAL (MOBILE QUOTA-PROOF) ====================

interface OfflineJournalInvPatch {
  id: string;
  newQty: number;
  remainingImeis?: string[];
  variants?: MobileVariant[];
  updatedAt: string;
}

interface OfflineSaleJournal {
  sales: SaleRecord[];
  inventoryPatches: Record<string, OfflineJournalInvPatch>;
}

const MAX_JOURNAL_SALES = 60;

function getOfflineJournalKey(storeId?: string): string {
  const sid = storeId || currentActiveStoreId || DEFAULT_STORE_ID;
  return `MOBILE_POS_OFFLINE_JOURNAL_${sid}`;
}

export function readOfflineSaleJournal(storeId?: string): OfflineSaleJournal {
  try {
    const raw = localStorage.getItem(getOfflineJournalKey(storeId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfflineSaleJournal>;
      return {
        sales: Array.isArray(parsed.sales) ? parsed.sales : [],
        inventoryPatches:
          parsed.inventoryPatches && typeof parsed.inventoryPatches === 'object'
            ? parsed.inventoryPatches
            : {},
      };
    }
  } catch {
    // ignore
  }
  return { sales: [], inventoryPatches: {} };
}

function writeOfflineSaleJournal(journal: OfflineSaleJournal, storeId?: string): void {
  try {
    localStorage.setItem(getOfflineJournalKey(storeId), JSON.stringify(journal));
  } catch {
    try {
      // Fallback: shrink to last 10 sales if storage is extraordinarily tight
      localStorage.setItem(
        getOfflineJournalKey(storeId),
        JSON.stringify({
          sales: journal.sales.slice(0, 10),
          inventoryPatches: journal.inventoryPatches,
        })
      );
    } catch {
      // ignore
    }
  }
}

export function recordLocalSaleInJournal(
  sale: SaleRecord,
  inventoryUpdates: Array<{
    id: string;
    newQty: number;
    remainingImeis?: string[];
    variants?: MobileVariant[];
    updatedAt?: string;
  }> = [],
  storeId?: string
): void {
  const journal = readOfflineSaleJournal(storeId);
  const filteredSales = journal.sales.filter(s => s.invNo !== sale.invNo);
  const nextSales = [sale, ...filteredSales].slice(0, MAX_JOURNAL_SALES);

  const nextPatches: Record<string, OfflineJournalInvPatch> = { ...journal.inventoryPatches };
  const now = sale.updatedAt || new Date().toISOString();
  for (const upd of inventoryUpdates) {
    const updTs = upd.updatedAt || now;
    const prev = nextPatches[upd.id];
    if (!prev || parseTimeMs(updTs) >= parseTimeMs(prev.updatedAt)) {
      nextPatches[upd.id] = {
        id: upd.id,
        newQty: upd.newQty,
        remainingImeis: upd.remainingImeis,
        variants: upd.variants,
        updatedAt: updTs,
      };
    }
  }

  // Prune inventory patches older than 14 days so journal stays tiny
  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
  for (const key of Object.keys(nextPatches)) {
    if (parseTimeMs(nextPatches[key].updatedAt) < cutoffMs) {
      delete nextPatches[key];
    }
  }

  writeOfflineSaleJournal({ sales: nextSales, inventoryPatches: nextPatches }, storeId);
  try {
    localStorage.setItem(PENDING_SALES_FLAG_KEY, '1');
  } catch {
    // ignore
  }
}

export function removeSaleFromJournal(invNo: string, storeId?: string): void {
  const journal = readOfflineSaleJournal(storeId);
  const nextSales = journal.sales.filter(s => s.invNo !== invNo);
  if (nextSales.length !== journal.sales.length) {
    writeOfflineSaleJournal({ ...journal, sales: nextSales }, storeId);
  }
}

export function clearOfflineSaleJournal(storeId?: string): void {
  try {
    localStorage.removeItem(getOfflineJournalKey(storeId));
    localStorage.removeItem(PENDING_SALES_FLAG_KEY);
  } catch {
    // ignore
  }
}

export function applyOfflineJournalToData(data: AppData, storeId?: string): AppData {
  const journal = readOfflineSaleJournal(storeId);
  if (journal.sales.length === 0 && Object.keys(journal.inventoryPatches).length === 0) {
    return data;
  }

  const salesTombstones = data.deletedIds?.sales || [];
  const salesMap = new Map<string, SaleRecord>();
  (data.sales || []).forEach(s => {
    if (s.invNo) salesMap.set(s.invNo, s);
  });

  let salesChanged = false;
  for (const jSale of journal.sales) {
    if (!jSale.invNo) continue;
    if (isItemTombstoned(jSale.invNo, jSale.updatedAt || jSale.date, salesTombstones)) {
      continue;
    }
    const existing = salesMap.get(jSale.invNo);
    if (!existing || parseTimeMs(jSale.updatedAt || jSale.date) > parseTimeMs(existing.updatedAt || existing.date)) {
      salesMap.set(jSale.invNo, jSale);
      salesChanged = true;
    }
  }

  let invChanged = false;
  const nextInventory = (data.inventory || []).map(item => {
    const patch = journal.inventoryPatches[item.id];
    if (!patch) return item;
    const itemMs = parseTimeMs(item.updatedAt || item.createdAt);
    const patchMs = parseTimeMs(patch.updatedAt);
    if (patchMs > itemMs) {
      invChanged = true;
      return {
        ...item,
        qty: patch.newQty,
        updatedAt: patch.updatedAt,
        imeis:
          patch.remainingImeis !== undefined
            ? patch.remainingImeis.length > 0
              ? patch.remainingImeis
              : undefined
            : item.imeis,
        imei:
          patch.remainingImeis !== undefined
            ? patch.remainingImeis.length > 0
              ? patch.remainingImeis.join(', ')
              : undefined
            : item.imei,
        variants: patch.variants !== undefined ? patch.variants : item.variants,
      };
    }
    return item;
  });

  if (!salesChanged && !invChanged) return data;

  const nextSales = salesChanged
    ? Array.from(salesMap.values()).sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date))
    : data.sales;

  return {
    ...data,
    sales: nextSales,
    inventory: nextInventory,
  };
}

// ==================== LOCAL STORAGE & INDEXEDDB ====================

export function loadStoredData(targetStoreId?: string): AppData {
  const sid = targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID;
  const activeSessionUser = getSavedSessionUser();
  const applySessionGate = (appData: AppData): AppData => ({
    ...appData,
    currentUser: activeSessionUser || undefined,
    currentRole: activeSessionUser?.role || 'admin',
  });

  try {
    const key = getLocalStorageKey(targetStoreId);
    const raw = localStorage.getItem(key);

    if (raw) {
      const parsed = JSON.parse(raw);
      const validation = validateBackupData(parsed);
      if (validation.valid && validation.data) {
        return applySessionGate(applyOfflineJournalToData(validation.data, sid));
      }
    }

    const mainKey = getLocalStorageKey(DEFAULT_STORE_ID);
    const mainRaw = localStorage.getItem(mainKey);
    if (mainRaw) {
      const parsedMain = JSON.parse(mainRaw);
      const validation = validateBackupData(parsedMain);
      if (validation.valid && validation.data) {
        return applySessionGate(applyOfflineJournalToData(validation.data, sid));
      }
    }

    const legacyRaw = localStorage.getItem(STORAGE_KEY);
    if (legacyRaw) {
      const parsedLegacy = JSON.parse(legacyRaw);
      const validation = validateBackupData(parsedLegacy);
      if (validation.valid && validation.data) {
        return applySessionGate(applyOfflineJournalToData(validation.data, sid));
      }
    }

    return applySessionGate(applyOfflineJournalToData(initialCleanData, sid));
  } catch (error) {
    console.error('Failed to parse local stored data:', error);
    return applySessionGate(applyOfflineJournalToData(initialCleanData, sid));
  }
}

export async function saveToIndexedDB(storeId: string, data: AppData): Promise<void> {
  try {
    const idb = await getIDB();
    const now = new Date().toISOString();
    await idb.put(IDB_STORE_NAME, { storeId, data, updatedAt: now });
    lastLocalSaveAt = now;
  } catch (err) {
    console.warn(`IndexedDB save error for store [${storeId}]:`, err);
  }
}

export async function loadFromIndexedDB(storeId: string): Promise<AppData | null> {
  try {
    const idb = await getIDB();
    const record = await idb.get(IDB_STORE_NAME, storeId);
    if (record && record.data) {
      const validation = validateBackupData(record.data);
      if (validation.valid && validation.data) {
        return validation.data;
      }
    }
  } catch (err) {
    console.warn(`IndexedDB load error for store [${storeId}]:`, err);
  }
  return null;
}

function stripLargePayloadForLocalStorage(data: AppData): AppData {
  const sanitizeImg = (img?: string): string | undefined => {
    if (!img) return undefined;
    if (img.startsWith('data:') || img.length > 500) {
      return undefined;
    }
    return img;
  };

  return {
    ...data,
    settings: data.settings
      ? {
          ...data.settings,
          logo: sanitizeImg(data.settings.logo),
          shopLogo: sanitizeImg(data.settings.shopLogo),
          invoiceLogo: sanitizeImg(data.settings.invoiceLogo),
          loginPageLogo: sanitizeImg(data.settings.loginPageLogo),
        }
      : data.settings,
    inventory: (data.inventory || []).map(item => ({
      ...item,
      image: sanitizeImg(item.image),
      purchasedCustomerImage: sanitizeImg(item.purchasedCustomerImage),
    })),
    khata: (data.khata || []).map(c => ({
      ...c,
      image: sanitizeImg(c.image),
      history: (c.history || []).map(h => ({
        ...h,
        receiptImage: sanitizeImg(h.receiptImage),
      })),
    })),
    expenses: (data.expenses || []).map(e => ({
      ...e,
      image: sanitizeImg(e.image),
    })),
    supplierPurchases: (data.supplierPurchases || []).map(p => ({
      ...p,
      invoiceImage: sanitizeImg(p.invoiceImage),
    })),
  };
}

export function safeSetLocalStorage(key: string, data: AppData): void {
  try {
    const sanitized = stripLargePayloadForLocalStorage(data);
    localStorage.setItem(key, JSON.stringify(sanitized));
    lastLocalSaveAt = new Date().toISOString();
  } catch {
    try {
      // First shed bulky audit/ledger arrays from localStorage mirror while preserving ALL sales & inventory
      const stripped = stripLargePayloadForLocalStorage(data);
      const compactMirror: AppData = {
        ...stripped,
        activities: [],
        imeiRecords: [],
        purchasesLedger: (stripped.purchasesLedger || []).slice(0, 60),
      };
      localStorage.setItem(key, JSON.stringify(compactMirror));
      lastLocalSaveAt = new Date().toISOString();
    } catch {
      try {
        for (const legacyKey of LEGACY_STORAGE_KEYS) {
          localStorage.removeItem(legacyKey);
        }
        const stripped = stripLargePayloadForLocalStorage(data);
        const minimal: AppData = {
          ...stripped,
          sales: (stripped.sales || []).slice(0, 120),
          activities: [],
          imeiRecords: [],
          purchasesLedger: [],
          stockAdjustments: [],
        };
        localStorage.setItem(key, JSON.stringify(minimal));
      } catch {
        // full data remains intact in IndexedDB
      }
    }
  }
}

export function saveStoredData(data: AppData, targetStoreId?: string): void {
  const storeId = targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID;
  const dataWithMeta: AppData = {
    ...data,
    backupVersion: CURRENT_BACKUP_VERSION,
    lastModified: data.lastModified || new Date().toISOString(),
  };

  const key = getLocalStorageKey(storeId);
  safeSetLocalStorage(key, dataWithMeta);

  saveToIndexedDB(storeId, dataWithMeta).catch(err => {
    console.warn(`IndexedDB save error for store [${storeId}]:`, err);
  });

  saveDailyAutomaticBackup(storeId, dataWithMeta).catch(() => {});
}

// ==================== MERGE ENGINE WITH TOMBSTONES & FIELD TIMESTAMPS ====================

export function mergeKhataCustomerRecords(
  ex: KhataCustomer,
  inc: KhataCustomer,
  preferExOnTie = false
): KhataCustomer {
  const exTime = parseTimeMs(ex.updatedAt || ex.lastUpdated);
  const incTime = parseTimeMs(inc.updatedAt || inc.lastUpdated);
  const exWins = exTime > incTime || (exTime === incTime && preferExOnTie);
  const winner = exWins ? ex : inc;
  const loser = exWins ? inc : ex;

  const mergedDeletedTxIds = Array.from(
    new Set([...(winner.deletedTxIds || []), ...(loser.deletedTxIds || [])])
  );
  const deletedTxSet = new Set(mergedDeletedTxIds);

  const winnerRawHist = Array.isArray(winner.history) ? winner.history : [];
  const loserRawHist = Array.isArray(loser.history) ? loser.history : [];

  const winnerFilteredHist = winnerRawHist.filter(tx => tx && tx.id && !deletedTxSet.has(tx.id));
  const loserById = new Map<string, KhataCustomer['history'][number]>();
  for (const tx of loserRawHist) {
    if (tx && tx.id && !deletedTxSet.has(tx.id)) {
      loserById.set(tx.id, tx);
    }
  }
  const winnerIds = new Set(winnerFilteredHist.map(tx => tx.id));

  const extraLoserTxs = loserRawHist.filter(
    tx => tx && tx.id && !deletedTxSet.has(tx.id) && !winnerIds.has(tx.id)
  );

  const winnerDeletedSet = new Set(winner.deletedTxIds || []);
  const newlyDeletedFromWinner = winnerRawHist.filter(
    tx => tx && tx.id && deletedTxSet.has(tx.id) && !winnerDeletedSet.has(tx.id)
  );

  const txSignedAmount = (tx: { type?: string; amount?: number }): number => {
    const amt = Number(tx.amount) || 0;
    return tx.type === 'credit' ? amt : -amt;
  };

  let adjustedBalance = Number(winner.balance) || 0;

  const mergedWinnerHist = winnerFilteredHist.map(wTx => {
    const lTx = loserById.get(wTx.id);
    if (!lTx) return wTx;

    const wUpd = parseTimeMs(wTx.updatedAt);
    const lUpd = parseTimeMs(lTx.updatedAt);
    const useLoserFields =
      lUpd > wUpd ||
      (lUpd === wUpd && lUpd > 0 && !preferExOnTie && parseTimeMs(lTx.date) > parseTimeMs(wTx.date));

    const chosenTx = useLoserFields ? lTx : wTx;
    if (useLoserFields) {
      adjustedBalance += txSignedAmount(lTx) - txSignedAmount(wTx);
    }

    const combinedAdjMap = new Map<string, NonNullable<typeof wTx.adjustmentHistory>[number]>();
    for (const adj of [...(wTx.adjustmentHistory || []), ...(lTx.adjustmentHistory || [])]) {
      if (adj && adj.id && !combinedAdjMap.has(adj.id)) {
        combinedAdjMap.set(adj.id, adj);
      }
    }
    const mergedAdjustments = Array.from(combinedAdjMap.values()).sort(
      (a, b) => parseTimeMs(b.adjustedAt) - parseTimeMs(a.adjustedAt)
    );

    return {
      ...chosenTx,
      ...(mergedAdjustments.length > 0 ? { adjustmentHistory: mergedAdjustments } : {}),
    };
  });

  for (const tx of extraLoserTxs) {
    adjustedBalance += txSignedAmount(tx);
  }
  for (const tx of newlyDeletedFromWinner) {
    adjustedBalance -= txSignedAmount(tx);
  }

  const mergedHistory = sortKhataHistoryNewestFirst([...mergedWinnerHist, ...extraLoserTxs]);

  return {
    ...loser,
    ...winner,
    balance: adjustedBalance,
    image: winner.image || loser.image,
    deletedTxIds: mergedDeletedTxIds.length > 0 ? mergedDeletedTxIds : undefined,
    history: mergedHistory,
  };
}

export function mergeAppData(local: AppData, remote: Partial<AppData>): AppData {
  const localSnapTime = parseTimeMs(local.lastModified);
  const remoteSnapTime = parseTimeMs(remote.lastModified);
  // If remote lacks timestamp (0) or local is newer/equal, prefer local when ambiguous
  const preferLocalWhenAmbiguous =
    remoteSnapTime === 0 || (localSnapTime > 0 && localSnapTime >= remoteSnapTime);

  const shouldPreferLocalGroup = (localGroupTs?: string, remoteGroupTs?: string): boolean => {
    const lTs = parseTimeMs(localGroupTs);
    const rTs = parseTimeMs(remoteGroupTs);
    if (lTs > 0 && rTs === 0) return true;
    if (rTs > 0 && lTs === 0) return false;
    if (lTs > 0 && rTs > 0) return lTs >= rTs;
    return preferLocalWhenAmbiguous;
  };

  const { deletedIds: mergedDeletedIds, deletedInventoryIds } = mergeDeletedIds(local, remote);

  const filterTombstoned = <T>(
    items: T[],
    key: SyncCollectionKey,
    idFn: (x: T) => string | undefined,
    timeFn: (x: T) => string | undefined
  ): T[] => {
    const tombstones = mergedDeletedIds[key] || [];
    if (tombstones.length === 0) return items;
    return items.filter(item => !isItemTombstoned(idFn(item), timeFn(item), tombstones));
  };

  const pickByTime = <T>(
    ex: T,
    inc: T,
    getTimeStr: (x: T) => string | undefined
  ): { winner: T; loser: T } => {
    const exTime = parseTimeMs(getTimeStr(ex));
    const incTime = parseTimeMs(getTimeStr(inc));
    if (exTime > incTime) return { winner: ex, loser: inc };
    if (incTime > exTime) return { winner: inc, loser: ex };
    return preferLocalWhenAmbiguous ? { winner: ex, loser: inc } : { winner: inc, loser: ex };
  };

  const mergeByField = <T>(
    arr1: T[] = [],
    arr2: T[] = [],
    keyFn: (item: T) => string | undefined,
    preferMergeFn?: (existing: T, incoming: T) => T
  ): T[] => {
    const map = new Map<string, T>();
    (arr1 || []).forEach(item => {
      const k = keyFn(item);
      if (k) map.set(k, item);
    });
    (arr2 || []).forEach(item => {
      const k = keyFn(item);
      if (k) {
        const existing = map.get(k);
        map.set(k, existing && preferMergeFn ? preferMergeFn(existing, item) : item);
      }
    });
    return Array.from(map.values());
  };

  const mergeCollection = <T>(
    key: SyncCollectionKey,
    localArr: T[] | undefined,
    remoteArr: T[] | undefined,
    idFn: (x: T) => string | undefined,
    timeFn: (x: T) => string | undefined,
    customResolve?: (ex: T, inc: T) => T
  ): T[] => {
    const base =
      remoteArr !== undefined
        ? mergeByField(
            localArr || [],
            remoteArr,
            idFn,
            customResolve || ((ex, inc) => pickByTime(ex, inc, timeFn).winner)
          )
        : localArr || [];
    return filterTombstoned(base, key, idFn, timeFn);
  };

  const localWinsSettings = shouldPreferLocalGroup(local.settingsUpdatedAt, remote.settingsUpdatedAt);
  const mergedSettings = remote.settings
    ? localWinsSettings
      ? {
          ...remote.settings,
          ...local.settings,
          logo: local.settings?.logo || remote.settings?.logo,
          shopLogo: local.settings?.shopLogo || remote.settings?.shopLogo,
          invoiceLogo: local.settings?.invoiceLogo || remote.settings?.invoiceLogo,
          loginPageLogo: local.settings?.loginPageLogo || remote.settings?.loginPageLogo,
        }
      : {
          ...local.settings,
          ...remote.settings,
          logo: remote.settings?.logo || local.settings?.logo,
          shopLogo: remote.settings?.shopLogo || local.settings?.shopLogo,
          invoiceLogo: remote.settings?.invoiceLogo || local.settings?.invoiceLogo,
          loginPageLogo: remote.settings?.loginPageLogo || local.settings?.loginPageLogo,
        }
    : local.settings;

  const localWinsCategories = shouldPreferLocalGroup(local.categoriesUpdatedAt, remote.categoriesUpdatedAt);
  const mergedCategories =
    remote.categories !== undefined
      ? localWinsCategories
        ? normalizeCategoriesList(local.categories || [])
        : normalizeCategoriesList(remote.categories || [])
      : normalizeCategoriesList(local.categories || []);

  const localWinsExpCategories = shouldPreferLocalGroup(
    local.expenseCategoriesUpdatedAt,
    remote.expenseCategoriesUpdatedAt
  );
  const mergedExpCategories =
    remote.expenseCategories !== undefined
      ? localWinsExpCategories
        ? local.expenseCategories || []
        : remote.expenseCategories
      : local.expenseCategories || defaultExpenseCategories;

  const localWinsOnlineAccounts = shouldPreferLocalGroup(
    local.onlineAccountsUpdatedAt,
    remote.onlineAccountsUpdatedAt
  );
  const mergedOnlineAccounts =
    remote.onlineAccounts !== undefined
      ? localWinsOnlineAccounts
        ? local.onlineAccounts || []
        : remote.onlineAccounts
      : local.onlineAccounts || defaultOnlineAccounts;

  const localWinsTabPrefs = shouldPreferLocalGroup(local.tabPreferencesUpdatedAt, remote.tabPreferencesUpdatedAt);
  const mergedTabPreferences =
    remote.tabPreferences !== undefined
      ? localWinsTabPrefs
        ? { ...(remote.tabPreferences || {}), ...(local.tabPreferences || {}) }
        : { ...(local.tabPreferences || {}), ...(remote.tabPreferences || {}) }
      : local.tabPreferences || {};

  const localWinsUsers = shouldPreferLocalGroup(local.usersUpdatedAt, remote.usersUpdatedAt);
  const mergedUsers =
    remote.users !== undefined
      ? localWinsUsers
        ? local.users || []
        : remote.users
      : local.users || [];

  const maxIso = (a?: string, b?: string): string | undefined => {
    const tA = parseTimeMs(a);
    const tB = parseTimeMs(b);
    if (tA === 0 && tB === 0) return undefined;
    return tA >= tB ? a : b;
  };

  const mergedResult: AppData = {
    ...local,
    ...remote,
    currentUser: local.currentUser ?? remote.currentUser,
    currentRole: local.currentUser
      ? local.currentRole
      : remote.currentUser
      ? remote.currentRole
      : local.currentRole || remote.currentRole || 'admin',
    backupVersion: CURRENT_BACKUP_VERSION,
    lastModified: maxIso(local.lastModified, remote.lastModified) || new Date().toISOString(),
    migrationDone: local.migrationDone || remote.migrationDone,
    settingsUpdatedAt: maxIso(local.settingsUpdatedAt, remote.settingsUpdatedAt),
    categoriesUpdatedAt: maxIso(local.categoriesUpdatedAt, remote.categoriesUpdatedAt),
    expenseCategoriesUpdatedAt: maxIso(local.expenseCategoriesUpdatedAt, remote.expenseCategoriesUpdatedAt),
    onlineAccountsUpdatedAt: maxIso(local.onlineAccountsUpdatedAt, remote.onlineAccountsUpdatedAt),
    tabPreferencesUpdatedAt: maxIso(local.tabPreferencesUpdatedAt, remote.tabPreferencesUpdatedAt),
    usersUpdatedAt: maxIso(local.usersUpdatedAt, remote.usersUpdatedAt),
    settings: mergedSettings,
    categories: mergedCategories,
    expenseCategories: mergedExpCategories,
    onlineAccounts: mergedOnlineAccounts,
    tabPreferences: mergedTabPreferences,
    users: mergedUsers,
    deletedIds: mergedDeletedIds,
    deletedInventoryIds,
    inventory: mergeCollection<InventoryItem>(
      'inventory',
      local.inventory,
      remote.inventory,
      i => i.id,
      i => i.updatedAt || i.createdAt,
      (ex, inc) => {
        const { winner, loser } = pickByTime(ex, inc, x => x.updatedAt || x.createdAt);
        const combinedHistory = [
          ...(Array.isArray(winner.usedPurchaseHistory) ? winner.usedPurchaseHistory : []),
          ...(Array.isArray(loser.usedPurchaseHistory) ? loser.usedPurchaseHistory : []),
        ];
        const historyMap = new Map<string, any>();
        for (const rec of combinedHistory) {
          if (rec && rec.id && !historyMap.has(rec.id)) {
            historyMap.set(rec.id, rec);
          }
        }
        return {
          ...loser,
          ...winner,
          image: winner.image || loser.image,
          purchasedCustomerImage: winner.purchasedCustomerImage || loser.purchasedCustomerImage,
          usedPurchaseHistory: historyMap.size > 0 ? Array.from(historyMap.values()) : undefined,
        };
      }
    ),
    sales: mergeCollection<SaleRecord>(
      'sales',
      local.sales,
      remote.sales,
      s => s.invNo,
      s => s.updatedAt || s.date
    ),
    khata: mergeCollection<KhataCustomer>(
      'khata',
      local.khata,
      remote.khata,
      k => k.id,
      k => k.updatedAt || k.lastUpdated,
      (ex, inc) => mergeKhataCustomerRecords(ex, inc, preferLocalWhenAmbiguous)
    ),
    expenses: mergeCollection<ExpenseItem>(
      'expenses',
      local.expenses,
      remote.expenses,
      e => e.id,
      e => e.updatedAt || e.date,
      (ex, inc) => {
        const { winner, loser } = pickByTime(ex, inc, x => x.updatedAt || x.date);
        return {
          ...loser,
          ...winner,
          image: winner.image || loser.image,
        };
      }
    ),
    supplierPurchases: mergeCollection<SupplierPurchase>(
      'supplierPurchases',
      local.supplierPurchases,
      remote.supplierPurchases,
      p => p.id || p.billNo,
      p => p.updatedAt || p.reversedAt || p.date,
      (ex, inc) => {
        const { winner, loser } = pickByTime(ex, inc, x => x.updatedAt || x.reversedAt || x.date);
        return {
          ...loser,
          ...winner,
          invoiceImage: winner.invoiceImage || loser.invoiceImage,
        };
      }
    ),
    imeiRecords: mergeCollection<ImeiRecord>(
      'imeiRecords',
      local.imeiRecords,
      remote.imeiRecords,
      r => r.id || r.imei,
      r => r.updatedAt || r.createdAt
    ),
    purchasesLedger: mergeCollection<PurchaseLedgerEntry>(
      'purchasesLedger',
      local.purchasesLedger,
      remote.purchasesLedger,
      l => l.id,
      l => l.updatedAt || l.date
    ),
    salesReturns: mergeCollection<SalesReturnRecord>(
      'salesReturns',
      local.salesReturns,
      remote.salesReturns,
      r => r.returnNo || r.id,
      r => r.updatedAt || r.returnDate
    ),
    stockAdjustments: mergeCollection<StockAdjustment>(
      'stockAdjustments',
      local.stockAdjustments,
      remote.stockAdjustments,
      a => a.id,
      a => a.updatedAt || a.adjustedAt
    ),
    dailyClosings: mergeCollection<DailyClosingRecord>(
      'dailyClosings',
      local.dailyClosings,
      remote.dailyClosings,
      d => d.id || d.date,
      d => d.updatedAt || d.createdAt || d.date
    ),
    activities: mergeCollection<ActivityLog>(
      'activities',
      local.activities,
      remote.activities,
      act => act.id,
      act => act.updatedAt || act.timestamp
    ),
  };
  return canonicalizeUsedCategoriesData(
    mergedResult
  ).nextData as AppData;
}

// ==================== MANUAL RECOVERY UTILITY (RESPECTS TOMBSTONES) ====================

/**
 * Manual-only recovery utility invoked when user explicitly clicks "Recover missing data".
 * Respects `deletedIds` tombstones strictly so deleted records are NEVER resurrected.
 */
export async function recoverAllMissingStoreData(
  currentData: AppData,
  targetStoreId?: string
): Promise<{ mergedData: AppData; recoveredPurchasesCount: number; totalRecoveredCount: number }> {
  const storeId = targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID;
  const initialCount =
    (currentData.supplierPurchases?.length || 0) +
    (currentData.inventory?.length || 0) +
    (currentData.sales?.length || 0) +
    (currentData.khata?.length || 0) +
    (currentData.expenses?.length || 0);
  const initialPurchaseCount = (currentData.supplierPurchases || []).length;

  let accumulatedData: AppData = { ...currentData };

  // 1. Scan localStorage partitions
  try {
    const candidateKeys = Array.from(
      new Set([
        getLocalStorageKey(storeId),
        getLocalStorageKey(DEFAULT_STORE_ID),
        STORAGE_KEY,
        ...LEGACY_STORAGE_KEYS,
      ])
    );
    for (const key of candidateKeys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        const validation = validateBackupData(parsed);
        if (validation.valid && validation.data) {
          accumulatedData = mergeAppData(accumulatedData, validation.data);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  // 2. Scan IndexedDB across store keys
  const storeIdsToScan = Array.from(
    new Set([storeId, DEFAULT_STORE_ID, 'USR-ADM-1793988681742', 'USR-ADM-1793966178251'])
  ).filter(Boolean);

  for (const sid of storeIdsToScan) {
    try {
      const idbData = await loadFromIndexedDB(sid);
      if (idbData) {
        accumulatedData = mergeAppData(accumulatedData, idbData);
      }
    } catch {
      // ignore
    }
  }

  // 3. Scan Firestore stores/{sid} + legacy pos_data (respecting tombstones via mergeAppData)
  const cloudPurchaseIds = new Set<string>();
  const cloudLedgerIds = new Set<string>();
  const cloudImeiIds = new Set<string>();

  if (!getQuotaExceededFlag()) {
    for (const sid of storeIdsToScan) {
      try {
        if (sid !== storeId) {
          const checkSnap = await getDoc(doc(db, STORES_COLLECTION, toValidFirestoreDocId(sid, 'STR'))).catch(() => null);
          if (!checkSnap || !checkSnap.exists()) continue;
        }
        const remoteStore = await loadAppDataFromFirestore(sid, { forceFullSync: true });
        if (remoteStore) {
          if (sid === storeId) {
            (remoteStore.supplierPurchases || []).forEach(p => {
              const id = p.id || p.billNo;
              if (id) cloudPurchaseIds.add(id);
            });
            (remoteStore.purchasesLedger || []).forEach(l => {
              if (l.id) cloudLedgerIds.add(l.id);
            });
            (remoteStore.imeiRecords || []).forEach(r => {
              const id = r.id || r.imei;
              if (id) cloudImeiIds.add(id);
            });
          }
          accumulatedData = mergeAppData(accumulatedData, remoteStore);
        }
      } catch {
        // ignore
      }
    }

    try {
      const legacyStore = await loadAppDataFromLegacyFirestore();
      if (legacyStore) {
        accumulatedData = mergeAppData(accumulatedData, legacyStore);
      }
    } catch {
      // ignore
    }
  }

  const finalPurchaseCount = (accumulatedData.supplierPurchases || []).length;
  const recoveredPurchasesCount = Math.max(0, finalPurchaseCount - initialPurchaseCount);
  const finalCount =
    (accumulatedData.supplierPurchases?.length || 0) +
    (accumulatedData.inventory?.length || 0) +
    (accumulatedData.sales?.length || 0) +
    (accumulatedData.khata?.length || 0) +
    (accumulatedData.expenses?.length || 0);
  const totalRecoveredCount = Math.max(0, finalCount - initialCount);

  await saveToIndexedDB(storeId, accumulatedData);
  safeSetLocalStorage(getLocalStorageKey(storeId), accumulatedData);

  if (totalRecoveredCount > 0 && !getQuotaExceededFlag()) {
    const missingPurchases = (accumulatedData.supplierPurchases || []).filter(p => {
      const id = p.id || p.billNo;
      return Boolean(id) && !cloudPurchaseIds.has(id);
    });
    const missingLedger = (accumulatedData.purchasesLedger || []).filter(
      l => Boolean(l.id) && !cloudLedgerIds.has(l.id)
    );
    const missingImeis = (accumulatedData.imeiRecords || []).filter(r => {
      const id = r.id || r.imei;
      return Boolean(id) && !cloudImeiIds.has(id);
    });

    if (missingPurchases.length > 0) {
      try {
        const now = new Date().toISOString();
        const safeSid = toValidFirestoreDocId(storeId, 'STR');
        const chunks = chunkArray(missingPurchases, 450);
        for (const chunk of chunks) {
          const batch = writeBatch(db);
          for (const pur of chunk) {
            const docId = toValidFirestoreDocId(pur.id || pur.billNo, 'PUR');
            const ref = doc(db, STORES_COLLECTION, safeSid, SUB_COLLECTIONS.PURCHASES, docId);
            batch.set(
              ref,
              sanitizeForFirestore({ ...pur, updatedAt: pur.updatedAt || now }) as Record<string, unknown>,
              { merge: true }
            );
          }
          await awaitWriteWithQuotaAndTimeout(batch.commit());
          recordCloudWrite(chunk.length);
        }
      } catch (err) {
        if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
      }
    }
    if (missingLedger.length > 0) {
      savePurchasesLedgerBatchToFirestore(missingLedger, storeId).catch(() => {});
    }
    if (missingImeis.length > 0) {
      saveImeiRecordsBatchToFirestore(missingImeis, storeId).catch(() => {});
    }
  }

  return {
    mergedData: accumulatedData,
    recoveredPurchasesCount,
    totalRecoveredCount,
  };
}

/**
 * Authoritative reconciliation when the offline pending-writes queue is empty
 * and live server data was loaded cleanly. Keeps cloud deletions & categories
 * exact across all devices while preserving locally cached media blobs if missing.
 */
export function reconcileWithAuthoritativeCloud(localFallback: AppData, cloudData: AppData): AppData {
  const { deletedIds, deletedInventoryIds } = mergeDeletedIds(localFallback, cloudData);
  const storeId = currentActiveStoreId || DEFAULT_STORE_ID;
  const withJournalLocal = applyOfflineJournalToData(localFallback, storeId);
  const journal = readOfflineSaleJournal(storeId);
  const journalSaleInvSet = new Set(journal.sales.map(s => s.invNo).filter(Boolean));

  const localInvImgById = new Map((withJournalLocal.inventory || []).map(i => [i.id, i.image]));
  const localInvCustImgById = new Map((withJournalLocal.inventory || []).map(i => [i.id, i.purchasedCustomerImage]));
  const localExpImgById = new Map((withJournalLocal.expenses || []).map(e => [e.id, e.image]));
  const localKhataImgById = new Map((withJournalLocal.khata || []).map(k => [k.id, k.image]));
  const localPurImgById = new Map(
    (withJournalLocal.supplierPurchases || []).map(p => [p.id || p.billNo, p.invoiceImage])
  );

  // Protect recently created local/offline sales that are NOT tombstoned and missing from cloud
  const cloudSaleMap = new Map((cloudData.sales || []).map(s => [s.invNo, s]));
  const salesTombstones = deletedIds.sales || [];
  const recentCutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const preservedLocalSales: SaleRecord[] = [];
  const preservedProductIds = new Set<string>();

  for (const localSale of withJournalLocal.sales || []) {
    if (!localSale.invNo) continue;
    if (isItemTombstoned(localSale.invNo, localSale.updatedAt || localSale.date, salesTombstones)) {
      continue;
    }
    const cloudSale = cloudSaleMap.get(localSale.invNo);
    const localMs = parseTimeMs(localSale.updatedAt || localSale.date);
    if (!cloudSale) {
      if (journalSaleInvSet.has(localSale.invNo) || localMs >= recentCutoffMs) {
        preservedLocalSales.push(localSale);
        (localSale.items || []).forEach(it => {
          if (it.id) preservedProductIds.add(it.id);
        });
      }
    } else if (localMs > parseTimeMs(cloudSale.updatedAt || cloudSale.date)) {
      cloudSaleMap.set(localSale.invNo, localSale);
    }
  }

  const finalSales =
    preservedLocalSales.length > 0
      ? [...preservedLocalSales, ...Array.from(cloudSaleMap.values())].sort(
          (a, b) => parseTimeMs(b.date) - parseTimeMs(a.date)
        )
      : Array.from(cloudSaleMap.values()).sort((a, b) => parseTimeMs(b.date) - parseTimeMs(a.date));

  const localInvById = new Map((withJournalLocal.inventory || []).map(i => [i.id, i]));

  return {
    ...cloudData,
    backupVersion: CURRENT_BACKUP_VERSION,
    migrationDone: cloudData.migrationDone || withJournalLocal.migrationDone,
    currentUser: withJournalLocal.currentUser || cloudData.currentUser,
    currentRole: withJournalLocal.currentRole || cloudData.currentRole || 'admin',
    settings: {
      ...cloudData.settings,
      logo: cloudData.settings?.logo || withJournalLocal.settings?.logo,
      shopLogo: cloudData.settings?.shopLogo || withJournalLocal.settings?.shopLogo,
      invoiceLogo: cloudData.settings?.invoiceLogo || withJournalLocal.settings?.invoiceLogo,
      loginPageLogo: cloudData.settings?.loginPageLogo || withJournalLocal.settings?.loginPageLogo,
    },
    deletedIds,
    deletedInventoryIds,
    sales: finalSales,
    inventory: (cloudData.inventory || []).map(item => {
      const localItem = localInvById.get(item.id);
      const localPatch = journal.inventoryPatches[item.id];
      const cloudMs = parseTimeMs(item.updatedAt || item.createdAt);
      const localMs = localItem ? parseTimeMs(localItem.updatedAt || localItem.createdAt) : 0;
      const shouldKeepLocalStock =
        localItem &&
        localMs > cloudMs &&
        (preservedProductIds.has(item.id) || (localPatch && parseTimeMs(localPatch.updatedAt) > cloudMs));

      if (shouldKeepLocalStock) {
        return {
          ...item,
          ...localItem,
          image: item.image || localInvImgById.get(item.id),
          purchasedCustomerImage: item.purchasedCustomerImage || localInvCustImgById.get(item.id),
        };
      }
      return {
        ...item,
        image: item.image || localInvImgById.get(item.id),
        purchasedCustomerImage: item.purchasedCustomerImage || localInvCustImgById.get(item.id),
      };
    }),
    expenses: (cloudData.expenses || []).map(exp => ({
      ...exp,
      image: exp.image || localExpImgById.get(exp.id),
    })),
    khata: (cloudData.khata || []).map(cust => ({
      ...cust,
      image: cust.image || localKhataImgById.get(cust.id),
    })),
    supplierPurchases: (cloudData.supplierPurchases || []).map(pur => ({
      ...pur,
      invoiceImage: pur.invoiceImage || localPurImgById.get(pur.id || pur.billNo),
    })),
  };
}

export async function enqueuePreservedLocalSalesIfMissingFromCloud(
  mergedData: AppData,
  remoteData: Partial<AppData>,
  storeId?: string
): Promise<void> {
  const sid = toValidFirestoreDocId(storeId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  const remoteSaleSet = new Set((remoteData.sales || []).map(s => s.invNo));
  const missingSales = (mergedData.sales || []).filter(s => s.invNo && !remoteSaleSet.has(s.invNo));
  if (missingSales.length === 0) return;

  const entries: Array<{
    op: 'set';
    path: string;
    data: Record<string, unknown>;
    merge: boolean;
    lastError: string;
  }> = [];

  const pendingList = await getPendingWrites().catch(() => [] as PendingWriteOp[]);
  const pendingPaths = new Set(pendingList.map(op => op.path));
  const now = new Date().toISOString();
  for (const sale of missingSales) {
    const saleDocId = toValidFirestoreDocId(sale.invNo, 'INV');
    const salePath = `${STORES_COLLECTION}/${sid}/${SUB_COLLECTIONS.SALES}/${saleDocId}`;
    if (pendingPaths.has(salePath)) continue;
    entries.push({
      op: 'set',
      path: salePath,
      data: sanitizeForFirestore({ ...sale, updatedAt: sale.updatedAt || sale.date || now }) as Record<string, unknown>,
      merge: true,
      lastError: 'Recovered offline sale queued for cloud sync',
    });
  }

  const remoteInvMap = new Map((remoteData.inventory || []).map(i => [i.id, i]));
  for (const inv of mergedData.inventory || []) {
    const rInv = remoteInvMap.get(inv.id);
    if (rInv && parseTimeMs(inv.updatedAt || inv.createdAt) > parseTimeMs(rInv.updatedAt || rInv.createdAt)) {
      const invId = toValidFirestoreDocId(inv.id, 'STK');
      const invPath = `${STORES_COLLECTION}/${sid}/${SUB_COLLECTIONS.INVENTORY}/${invId}`;
      if (pendingPaths.has(invPath)) continue;
      entries.push({
        op: 'set',
        path: invPath,
        data: sanitizeForFirestore({
          qty: inv.qty,
          imeis: inv.imeis || [],
          imei: inv.imei || null,
          variants: inv.variants,
          updatedAt: inv.updatedAt,
        }) as Record<string, unknown>,
        merge: true,
        lastError: 'Recovered offline stock deduction queued for cloud sync',
      });
    }
  }

  if (entries.length > 0) {
    await enqueuePendingWritesBatch(entries, true);
    processPendingWritesQueue().catch(() => {});
  }
}

// ==================== STARTUP INITIALIZATION ====================

/**
 * Exact startup order:
 * 1) Load IndexedDB / localStorage -> show UI immediately
 * 2) Start pending-writes queue retry engine (uploads ONLY pending local writes)
 * 3) Fetch Firestore -> reconcile authoritatively if no pending local writes, else merge with tombstones
 * 4) If root doc exists and !migrationDone, run one-time migration cleanly.
 */
export async function migrateAndInitializeData(
  onDataLoaded: (data: AppData) => void,
  targetStoreId?: string,
  options?: {
    currentState?: AppData;
    preMigratedData?: AppData;
    forceServer?: boolean;
    forceFullSync?: boolean;
    skipCloudIfUnauthenticated?: boolean;
    skipCloudIfBaselineExists?: boolean;
    skipSubcollectionsIfRecentMs?: number;
    catchUpSinceIso?: string;
    lightCatchUpSinceIso?: string;
  }
): Promise<void> {
  const storeId = targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID;
  setActiveStoreId(storeId);
  startSyncBackgroundLoop();

  try {
    let currentBestData: AppData;

    if (options?.preMigratedData) {
      currentBestData = applyOfflineJournalToData(options.preMigratedData, storeId);
      onDataLoaded(currentBestData);
    } else if (options?.currentState) {
      currentBestData = applyOfflineJournalToData(options.currentState, storeId);
      try {
        const idbData = await loadFromIndexedDB(storeId);
        if (idbData) {
          currentBestData = applyOfflineJournalToData(mergeAppData(idbData, currentBestData), storeId);
          onDataLoaded(currentBestData);
        }
      } catch (idbErr) {
        console.warn('Manual sync IndexedDB rehydration warning:', idbErr);
      }
    } else {
      // 1. Immediate render from localStorage mirror + offline journal
      const localData = loadStoredData(storeId);
      currentBestData = localData;
      onDataLoaded(localData);

      // 2. Load IndexedDB -> hydrate sync cursor -> merge with tombstones -> show UI immediately
      try {
        await hydrateSyncBaselineFromIDB(storeId);
        let idbData = await loadFromIndexedDB(storeId);
        if (!idbData) {
          const backups = await listAutomaticBackups(storeId);
          if (backups.length > 0 && backups[0]?.data) {
            const v = validateBackupData(backups[0].data);
            if (v.valid && v.data) {
              idbData = v.data;
              await saveToIndexedDB(storeId, idbData);
            }
          }
        }
        if (idbData) {
          if (!getStoreSyncBaselineIso(storeId)) {
            const derivedCursor = deriveCursorFromLocalData(idbData);
            if (derivedCursor) {
              setStoreSyncBaselineIso(storeId, derivedCursor);
            } else if (
              idbData.migrationDone ||
              (idbData.inventory?.length || 0) > 0 ||
              (idbData.sales?.length || 0) > 0
            ) {
              setStoreSyncBaselineIso(storeId, new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString());
            }
          }
          currentBestData = applyOfflineJournalToData(mergeAppData(localData, idbData), storeId);
          onDataLoaded(currentBestData);
        }
      } catch (idbErr) {
        console.warn('Initial IndexedDB rehydration warning:', idbErr);
      }
    }

    // Save today's automatic daily safety backup in IndexedDB
    saveDailyAutomaticBackup(storeId, currentBestData).catch(() => {});

    // Flush any pending writes queued while offline before reconciling with server
    await processPendingWritesQueue().catch(() => {});
    const remainingPendingOps = await getPendingWrites();

    // Wait for login before fetching all store collections unless a session is already active
    if (options?.skipCloudIfUnauthenticated && !getSavedSessionUser()) {
      onDataLoaded(currentBestData);
      return;
    }

    // When a sync baseline already exists on startup (or local store already has records),
    // real-time incremental delta listeners handle updates cleanly without full re-downloads.
    const hasLocalStoreRecords =
      (currentBestData.inventory?.length || 0) > 0 ||
      (currentBestData.sales?.length || 0) > 0 ||
      (currentBestData.khata?.length || 0) > 0;
    if (
      options?.skipCloudIfBaselineExists &&
      !options?.catchUpSinceIso &&
      !options?.lightCatchUpSinceIso &&
      (getStoreSyncBaselineIso(storeId) || hasLocalStoreRecords)
    ) {
      if (!getStoreSyncBaselineIso(storeId)) {
        const derived = deriveCursorFromLocalData(currentBestData) || new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
        setStoreSyncBaselineIso(storeId, derived);
      }
      onDataLoaded(currentBestData);
      return;
    }

    // 3. Fetch Firestore (incremental delta cursor when baseline exists, full only on first sync)
    // Track in-flight load so real-time listeners wait for baseline cursor before attaching (avoids 2x full DB reads)
    const loadPromise = loadAppDataFromFirestoreWithMeta(storeId, {
      forceServer: options?.forceServer,
      forceFullSync: options?.forceFullSync,
      skipSubcollectionsIfRecentMs: options?.skipSubcollectionsIfRecentMs,
      catchUpSinceIso: options?.catchUpSinceIso,
      lightCatchUpSinceIso: options?.lightCatchUpSinceIso,
    });
    inFlightCloudSyncByStore.set(storeId, loadPromise);
    let remoteRes: CloudLoadResult;
    try {
      remoteRes = await loadPromise;
    } finally {
      if (inFlightCloudSyncByStore.get(storeId) === loadPromise) {
        inFlightCloudSyncByStore.delete(storeId);
      }
    }
    const { data: remoteData, fromServer, isFullSnapshot } = remoteRes;

    if (remoteData) {
      let mergedData =
        remainingPendingOps.length === 0 && fromServer && isFullSnapshot
          ? reconcileWithAuthoritativeCloud(currentBestData, remoteData as AppData)
          : mergeAppData(currentBestData, remoteData);

      if (fromServer && isFullSnapshot) {
        enqueuePreservedLocalSalesIfMissingFromCloud(mergedData, remoteData, storeId).catch(() => {});
      }

      // 4. One-time subcollection migration if needed (skip while quota cooldown is active)
      if (!remoteData.migrationDone && !getQuotaExceededFlag()) {
        const migrated = await runOneTimeSubcollectionMigration(mergedData, remoteData, storeId);
        if (migrated) {
          mergedData = migrated;
        }
      }

      await saveToIndexedDB(storeId, mergedData);
      safeSetLocalStorage(getLocalStorageKey(storeId), mergedData);
      onDataLoaded(mergedData);
    } else {
      onDataLoaded(currentBestData);
    }
  } catch (err) {
    console.error(`Error initializing store [${storeId}]:`, err);
    onDataLoaded(options?.currentState || loadStoredData(storeId));
  }
}

export const initializeIndexedDB = migrateAndInitializeData;

/**
 * Resets all stored data cleanly for the active store.
 * Automatically downloads a JSON backup of current data first so nothing can be lost by mistake.
 */
export async function clearAllStoredData(targetStoreId?: string, currentData?: AppData): Promise<AppData> {
  const storeId = targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID;

  // Automatically download a JSON backup before destructive clear
  const dataToBackup = currentData || (await loadFromIndexedDB(storeId)) || loadStoredData(storeId);
  if (
    dataToBackup &&
    ((dataToBackup.inventory?.length || 0) > 0 ||
      (dataToBackup.sales?.length || 0) > 0 ||
      (dataToBackup.khata?.length || 0) > 0 ||
      (dataToBackup.expenses?.length || 0) > 0 ||
      (dataToBackup.supplierPurchases?.length || 0) > 0)
  ) {
    downloadJsonBackup(dataToBackup, 'safety_backup_before_clear_');
  }

  try {
    clearOfflineSaleJournal(storeId);
    localStorage.removeItem(getLocalStorageKey(storeId));
    if (storeId === DEFAULT_STORE_ID) {
      localStorage.removeItem(STORAGE_KEY);
      for (const key of LEGACY_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }

  try {
    const idb = await getIDB();
    await idb.delete(IDB_STORE_NAME, storeId);
  } catch {
    // ignore
  }

  const now = new Date().toISOString();
  const clean: AppData = {
    ...initialCleanData,
    lastModified: now,
    settingsUpdatedAt: now,
    categoriesUpdatedAt: now,
    expenseCategoriesUpdatedAt: now,
    onlineAccountsUpdatedAt: now,
    tabPreferencesUpdatedAt: now,
    migrationDone: true,
  };

  try {
    await saveAppDataToFirestore(clean, storeId);
  } catch (err) {
    console.warn(`Firebase Firestore reset warning for store [${storeId}]:`, err);
  }

  await saveToIndexedDB(storeId, clean);
  safeSetLocalStorage(getLocalStorageKey(storeId), clean);

  return clean;
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    result.push(items.slice(i, i + chunkSize));
  }
  return result;
}

export interface StorageUsageStats {
  photoCount: number;
  photoBreakdown: {
    inventory: number;
    khata: number;
    expenses: number;
    purchases: number;
    logos: number;
  };
  photoBytes: number;
  textBytes: number;
  totalBytes: number;
  firestoreFreeLimitBytes: number;
  remainingBytes: number;
  usedPercent: number;
  estimatedRemainingPhotos: number;
  avgPhotoBytes: number;
}

export const FIRESTORE_FREE_STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GiB (1,024 MB) Free Spark Firestore storage

function utf8ByteLength(str?: string): number {
  if (!str) return 0;
  try {
    return new Blob([str]).size;
  } catch {
    return str.length;
  }
}

/**
 * Pure local calculation (0 Firestore reads) of stored photo size & total database size
 * against Firebase Firestore's 1 GiB (1,024 MB) free storage limit.
 */
export function calculateStorageUsageStats(appData?: AppData | null): StorageUsageStats {
  const data = appData || initialCleanData;
  let inventoryPhotos = 0;
  let khataPhotos = 0;
  let expensePhotos = 0;
  let purchasePhotos = 0;
  let logoPhotos = 0;
  let photoBytes = 0;

  (data.inventory || []).forEach(item => {
    if (item.image) {
      inventoryPhotos++;
      photoBytes += utf8ByteLength(item.image);
    }
    if (item.purchasedCustomerImage) {
      inventoryPhotos++;
      photoBytes += utf8ByteLength(item.purchasedCustomerImage);
    }
  });
  (data.khata || []).forEach(k => {
    if (k.image) {
      khataPhotos++;
      photoBytes += utf8ByteLength(k.image);
    }
  });
  (data.expenses || []).forEach(e => {
    if (e.image) {
      expensePhotos++;
      photoBytes += utf8ByteLength(e.image);
    }
  });
  (data.supplierPurchases || []).forEach(p => {
    if (p.invoiceImage) {
      purchasePhotos++;
      photoBytes += utf8ByteLength(p.invoiceImage);
    }
  });

  const uniqueLogos = new Set(
    [
      data.settings?.shopLogo,
      data.settings?.invoiceLogo,
      data.settings?.loginPageLogo,
      data.settings?.logo,
    ].filter((v): v is string => Boolean(v && v.startsWith('data:')))
  );
  uniqueLogos.forEach(src => {
    logoPhotos++;
    photoBytes += utf8ByteLength(src);
  });

  let totalBytes = photoBytes;
  try {
    const serialized = JSON.stringify(data);
    totalBytes = Math.max(photoBytes, utf8ByteLength(serialized));
  } catch {
    totalBytes = photoBytes;
  }

  const textBytes = Math.max(0, totalBytes - photoBytes);
  const photoCount = inventoryPhotos + khataPhotos + expensePhotos + purchasePhotos + logoPhotos;
  const avgPhotoBytes = photoCount > 0 ? Math.round(photoBytes / photoCount) : 75 * 1024; // ~75 KB compressed photo avg
  const remainingBytes = Math.max(0, FIRESTORE_FREE_STORAGE_LIMIT_BYTES - totalBytes);
  const usedPercent = Math.min(100, (totalBytes / FIRESTORE_FREE_STORAGE_LIMIT_BYTES) * 100);
  const estimatedRemainingPhotos = avgPhotoBytes > 0 ? Math.floor(remainingBytes / avgPhotoBytes) : 0;

  return {
    photoCount,
    photoBreakdown: {
      inventory: inventoryPhotos,
      khata: khataPhotos,
      expenses: expensePhotos,
      purchases: purchasePhotos,
      logos: logoPhotos,
    },
    photoBytes,
    textBytes,
    totalBytes,
    firestoreFreeLimitBytes: FIRESTORE_FREE_STORAGE_LIMIT_BYTES,
    remainingBytes,
    usedPercent,
    estimatedRemainingPhotos,
    avgPhotoBytes,
  };
}

const inFlightMediaOffloadByStore = new Map<string, Promise<void>>();

/**
 * One-time, 0-read background migration that moves existing inline base64 photos
 * from operational documents (`inventory`, `khata`, `expenses`, `purchases`, `stores/main_store`)
 * into `stores/{storeId}/media/{mediaId}` without bumping `updatedAt`.
 * Preserves every existing photo and keeps future live-sync payloads tiny (<1 KB/doc).
 */
export async function offloadExistingInlinePhotosOnce(
  currentData: AppData,
  targetStoreId?: string
): Promise<void> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');
  try {
    if (localStorage.getItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${storeId}`) === '1') {
      return;
    }
  } catch {
    // ignore storage read error
  }

  if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
    return;
  }

  const existingPromise = inFlightMediaOffloadByStore.get(storeId);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    try {
      const pendingInit = inFlightCloudSyncByStore.get(storeId);
      if (pendingInit) {
        await pendingInit.catch(() => {});
        try {
          if (localStorage.getItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${storeId}`) === '1') {
            return;
          }
        } catch {
          // ignore
        }
      }

      const authUser = await ensureAnonymousAuth();
      if (!authUser || getQuotaExceededFlag()) return;

      const uploadedHashes = getUploadedMediaHashesMap(storeId);
      const ops: Array<{
        pathSegments: [string, ...string[]];
        payload: Record<string, unknown>;
        hashMark?: { mediaId: string; hash: string };
      }> = [];
      const nowIso = new Date().toISOString();

      // 1. Brand logos on stores/{storeId}
      if (currentData.settings) {
        const logoKeys = ['logo', 'shopLogo', 'invoiceLogo', 'loginPageLogo'] as const;
        const inlineLogos: Record<string, string> = {};
        const settingsPatch: Record<string, unknown> = {};
        for (const lk of logoKeys) {
          const val = currentData.settings[lk];
          if (typeof val === 'string' && val.startsWith('data:') && val.length > 2048) {
            const safeLogo =
              val.startsWith('data:image/') && val.length > 180_000
                ? await compressDataUrlUnderLimit(val, 180_000)
                : val;
            inlineLogos[lk] = safeLogo;
            settingsPatch[lk] = deleteField();
          }
        }
        if (Object.keys(inlineLogos).length > 0) {
          const brandHash = computeMediaHash(
            Object.entries(inlineLogos)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => `${k}:${v}`)
              .join('|')
          );
          settingsPatch.brandLogosHash = brandHash;
          if (uploadedHashes['BRAND_LOGOS'] !== brandHash) {
            ops.push({
              pathSegments: [STORES_COLLECTION, storeId, SUB_COLLECTIONS.MEDIA, 'BRAND_LOGOS'],
              payload: {
                ...inlineLogos,
                brandLogosHash: brandHash,
                updatedAt: nowIso,
              },
              hashMark: { mediaId: 'BRAND_LOGOS', hash: brandHash },
            });
          }
          if (currentData.settings.brandLogosHash !== brandHash || uploadedHashes['BRAND_LOGOS'] !== brandHash) {
            ops.push({
              pathSegments: [STORES_COLLECTION, storeId],
              payload: {
                settings: settingsPatch,
              },
            });
          }
        }
      }

      const queueDocMedia = async (
        subCol: string,
        docId: string,
        fallbackTimestamp: string,
        fields: Array<{
          value?: string;
          existingMediaId?: string;
          existingHash?: string;
          field: string;
          mediaIdField: string;
          hashField: string;
          mediaDocId: string;
        }>
      ) => {
        const parentPatch: Record<string, unknown> = {};
        let needsParentPatch = false;

        for (const f of fields) {
          if (typeof f.value === 'string' && f.value.startsWith('data:') && f.value.length > 2048) {
            const safeValue =
              f.value.startsWith('data:image/') && f.value.length > FIRESTORE_SAFE_IMAGE_MAX_BYTES
                ? await compressDataUrlUnderLimit(f.value, FIRESTORE_SAFE_IMAGE_MAX_BYTES)
                : f.value;
            const hash = computeMediaHash(safeValue);
            if (uploadedHashes[f.mediaDocId] !== hash) {
              ops.push({
                pathSegments: [STORES_COLLECTION, storeId, SUB_COLLECTIONS.MEDIA, f.mediaDocId],
                payload: {
                  dataUrl: safeValue,
                  hash,
                  updatedAt: fallbackTimestamp,
                },
                hashMark: { mediaId: f.mediaDocId, hash },
              });
            }
            if (
              f.existingMediaId !== f.mediaDocId ||
              f.existingHash !== hash ||
              uploadedHashes[f.mediaDocId] !== hash
            ) {
              parentPatch[f.mediaIdField] = f.mediaDocId;
              parentPatch[f.hashField] = hash;
              parentPatch[f.field] = deleteField();
              needsParentPatch = true;
            }
          }
        }

        if (needsParentPatch) {
          ops.push({
            pathSegments: [STORES_COLLECTION, storeId, subCol, docId],
            payload: parentPatch,
          });
        }
      };

      // 2. Inventory photos & used mobile customer photos
      for (const item of currentData.inventory || []) {
        if (!item?.id) continue;
        const docId = toValidFirestoreDocId(item.id, 'STK');
        await queueDocMedia(SUB_COLLECTIONS.INVENTORY, docId, item.updatedAt || item.createdAt || nowIso, [
          {
            value: item.image,
            existingMediaId: item.imageMediaId,
            existingHash: item.imageHash,
            field: 'image',
            mediaIdField: 'imageMediaId',
            hashField: 'imageHash',
            mediaDocId: `${docId}_img`,
          },
          {
            value: item.purchasedCustomerImage,
            existingMediaId: item.purchasedCustomerImageMediaId,
            existingHash: item.purchasedCustomerImageHash,
            field: 'purchasedCustomerImage',
            mediaIdField: 'purchasedCustomerImageMediaId',
            hashField: 'purchasedCustomerImageHash',
            mediaDocId: `${docId}_cust`,
          },
        ]);
      }

      // 3. Khata customer photos
      for (const cust of currentData.khata || []) {
        if (!cust?.id) continue;
        const docId = toValidFirestoreDocId(cust.id, 'KHT');
        await queueDocMedia(SUB_COLLECTIONS.KHATA, docId, cust.updatedAt || cust.lastUpdated || nowIso, [
          {
            value: cust.image,
            existingMediaId: cust.imageMediaId,
            existingHash: cust.imageHash,
            field: 'image',
            mediaIdField: 'imageMediaId',
            hashField: 'imageHash',
            mediaDocId: `${docId}_img`,
          },
        ]);
      }

      // 4. Expense receipt photos
      for (const exp of currentData.expenses || []) {
        if (!exp?.id) continue;
        const docId = toValidFirestoreDocId(exp.id, 'EXP');
        await queueDocMedia(SUB_COLLECTIONS.EXPENSES, docId, exp.updatedAt || exp.date || nowIso, [
          {
            value: exp.image,
            existingMediaId: exp.imageMediaId,
            existingHash: exp.imageHash,
            field: 'image',
            mediaIdField: 'imageMediaId',
            hashField: 'imageHash',
            mediaDocId: `${docId}_img`,
          },
        ]);
      }

      // 5. Supplier purchase invoice photos
      for (const pur of currentData.supplierPurchases || []) {
        const rawId = pur?.id || pur?.billNo;
        if (!rawId) continue;
        const docId = toValidFirestoreDocId(rawId, 'PUR');
        await queueDocMedia(SUB_COLLECTIONS.PURCHASES, docId, pur.updatedAt || pur.date || nowIso, [
          {
            value: pur.invoiceImage,
            existingMediaId: pur.invoiceImageMediaId,
            existingHash: pur.invoiceImageHash,
            field: 'invoiceImage',
            mediaIdField: 'invoiceImageMediaId',
            hashField: 'invoiceImageHash',
            mediaDocId: `${docId}_inv`,
          },
        ]);
      }

      if (ops.length > 0) {
        const chunks = chunkArray(ops, 8);
        for (const chunk of chunks) {
          if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
            return;
          }
          const batch = writeBatch(db);
          for (const op of chunk) {
            const ref = doc(db, ...op.pathSegments);
            batch.set(ref, op.payload, { merge: true });
          }
          await awaitWriteWithQuotaAndTimeout(batch.commit(), 25000);
          recordCloudWrite(chunk.length);

          let hashDirty = false;
          for (const op of chunk) {
            if (op.hashMark) {
              uploadedHashes[op.hashMark.mediaId] = op.hashMark.hash;
              hashDirty = true;
            }
          }
          if (hashDirty) {
            saveUploadedMediaHashesMap(storeId, uploadedHashes);
          }
        }
      }

      try {
        localStorage.setItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${storeId}`, '1');
      } catch {
        // ignore
      }
    } catch (err) {
      if (isQuotaError(err)) setQuotaExceededFlag(true, err, 'write');
      console.warn('Background media offload notice:', err);
    } finally {
      inFlightMediaOffloadByStore.delete(storeId);
    }
  })();

  inFlightMediaOffloadByStore.set(storeId, task);
  return task;
}

// ==================== QUOTA-SAFE PARITY CHECK & AUTO-RECONCILE ====================

export interface CloudParityReconcileResult {
  changed: boolean;
  data: AppData;
  uploadedCount: number;
  downloadedCount: number;
  checkedCollections: number;
  skippedReason?: string;
}

const PARITY_COOLDOWN_MS = 60 * 60 * 1000;
const PARITY_SIG_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const PARITY_LAST_AT_PREFIX = 'MOBILE_POS_PARITY_LAST_AT_';
const PARITY_SIG_MAP_PREFIX = 'MOBILE_POS_PARITY_SIG_';
const inFlightParityByStore = new Map<string, Promise<CloudParityReconcileResult>>();
const lastParityCheckAtByStore = new Map<string, number>();
const paritySigCooldownByStore = new Map<string, Map<string, { sig: string; at: number }>>();

export function readPersistedLastParityAt(storeId: string): number {
  const mem = lastParityCheckAtByStore.get(storeId) || 0;
  if (mem > 0) return mem;
  try {
    const raw = localStorage.getItem(`${PARITY_LAST_AT_PREFIX}${storeId}`);
    const parsed = raw ? Number(raw) : 0;
    if (Number.isFinite(parsed) && parsed > 0) {
      lastParityCheckAtByStore.set(storeId, parsed);
      return parsed;
    }
  } catch {
    // ignore
  }
  return 0;
}

export function writePersistedLastParityAt(storeId: string, ms: number): void {
  lastParityCheckAtByStore.set(storeId, ms);
  try {
    localStorage.setItem(`${PARITY_LAST_AT_PREFIX}${storeId}`, String(ms));
  } catch {
    // ignore
  }
}

function getPersistedParitySigMap(storeId: string): Map<string, { sig: string; at: number }> {
  let map = paritySigCooldownByStore.get(storeId);
  if (map) return map;
  map = new Map();
  try {
    const raw = localStorage.getItem(`${PARITY_SIG_MAP_PREFIX}${storeId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { sig: string; at: number }>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.sig === 'string' && typeof v.at === 'number') {
            map.set(k, v);
          }
        }
      }
    }
  } catch {
    // ignore
  }
  paritySigCooldownByStore.set(storeId, map);
  return map;
}

function savePersistedParitySigMap(
  storeId: string,
  map: Map<string, { sig: string; at: number }>
): void {
  paritySigCooldownByStore.set(storeId, map);
  try {
    const obj: Record<string, { sig: string; at: number }> = {};
    map.forEach((v, k) => {
      obj[k] = v;
    });
    localStorage.setItem(`${PARITY_SIG_MAP_PREFIX}${storeId}`, JSON.stringify(obj));
  } catch {
    // ignore
  }
}

function getParityV2IdbKey(storeId: string): string {
  return `__parity_v2_${storeId}`;
}

async function isParityV2Done(storeId: string): Promise<boolean> {
  try {
    if (localStorage.getItem(`${PARITY_V2_DONE_PREFIX}${storeId}`) === '1') {
      return true;
    }
  } catch {
    // ignore
  }
  try {
    const idb = await getIDB();
    const rec = (await idb.get(IDB_STORE_NAME, getParityV2IdbKey(storeId))) as { done?: boolean } | undefined;
    if (rec?.done) {
      try {
        localStorage.setItem(`${PARITY_V2_DONE_PREFIX}${storeId}`, '1');
      } catch {
        // ignore
      }
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export async function markParityV2Done(storeId: string): Promise<void> {
  try {
    localStorage.setItem(`${PARITY_V2_DONE_PREFIX}${storeId}`, '1');
  } catch {
    // ignore
  }
  try {
    const idb = await getIDB();
    await idb.put(IDB_STORE_NAME, {
      storeId: getParityV2IdbKey(storeId),
      done: true,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    // ignore
  }
}

/**
 * Quota-safe bi-directional cloud parity check and repair:
 * - Uses Firestore `getCountFromServer` (1 read per collection = 10 reads total) with persisted 20-minute cooldown.
 * - Never performs unbounded full-collection scans on routine runs, reloads, or pending-queue conflicts;
 *   when counts differ (and the collection has no local pending writes), queries only a bounded recent window.
 * - Strictly respects `deletedIds` tombstones (deletes stale tombstoned cloud docs, never resurrects deleted items).
 */
export async function reconcileStoreWithCloudParity(
  currentData: AppData,
  targetStoreId?: string,
  options?: {
    force?: boolean;
    allowV2Repair?: boolean;
    allowFullScan?: boolean;
  }
): Promise<CloudParityReconcileResult> {
  const storeId = toValidFirestoreDocId(targetStoreId || currentActiveStoreId || DEFAULT_STORE_ID, 'STR');

  const existingInFlight = inFlightParityByStore.get(storeId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const noOp = (reason: string): CloudParityReconcileResult => ({
    changed: false,
    data: currentData,
    uploadedCount: 0,
    downloadedCount: 0,
    checkedCollections: 0,
    skippedReason: reason,
  });

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return noOp('offline');
  }
  if (getQuotaExceededFlag()) {
    return noOp('quota_exceeded');
  }

  const lastRunAt = readPersistedLastParityAt(storeId);
  if (!options?.force && Date.now() - lastRunAt < PARITY_COOLDOWN_MS) {
    return noOp('cooldown');
  }

  const run = async (): Promise<CloudParityReconcileResult> => {
    let workingData: AppData = applyOfflineJournalToData(currentData, storeId);
    let uploadedCount = 0;
    let downloadedCount = 0;
    let checkedCollections = 0;
    let hadReadError = false;
    let maxServerDocMs = 0;

    try {
      const pendingInit = inFlightCloudSyncByStore.get(storeId);
      if (pendingInit) {
        await pendingInit.catch(() => {});
      }

      const authUser = await ensureAnonymousAuth();
      if (!authUser || getQuotaExceededFlag()) {
        return noOp('auth_or_quota');
      }

      // Flush any locally queued writes before checking cloud counts
      await processPendingWritesQueue({ manualRetry: Boolean(options?.force) }).catch(() => {});
      if (getQuotaExceededFlag()) {
        return noOp('quota_exceeded_after_flush');
      }
      const remainingPendingOps = await getPendingWrites().catch(() => [] as PendingWriteOp[]);
      if (!options?.force && remainingPendingOps.length > 0) {
        return noOp('pending_queue_active');
      }
      const remainingPendingPaths = new Set(remainingPendingOps.map(op => op.path));
      const pendingSubCols = new Set(
        remainingPendingOps
          .map(op => op.path.split('/').filter(Boolean)[2])
          .filter((sc): sc is string => Boolean(sc))
      );

      writePersistedLastParityAt(storeId, Date.now());

      // Step A: Fetch authoritative root config & tombstones (1 read)
      const rootDocRef = doc(db, STORES_COLLECTION, storeId);
      let rootSnap: any = null;
      try {
        rootSnap = await withReadTimeout(getDocFromServer(rootDocRef), 8000);
        recordCloudRead(1);
      } catch (err: any) {
        if (isQuotaError(err)) {
          setQuotaExceededFlag(true, err, 'read');
          return noOp('quota_exceeded');
        }
        try {
          rootSnap = await withReadTimeout(getDoc(rootDocRef), 6000);
          if (rootSnap && rootSnap.metadata && !rootSnap.metadata.fromCache) {
            recordCloudRead(1);
          }
        } catch {
          rootSnap = null;
        }
      }

      let remoteRootTombstonesCount = 0;
      if (rootSnap && rootSnap.exists()) {
        const rootData = rootSnap.data() as Record<string, unknown>;
        const rootNormalizedDeleted = normalizeDeletedIds(rootData as Partial<AppData>);
        remoteRootTombstonesCount = Object.values(rootNormalizedDeleted).reduce(
          (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
          0
        );

        const rootMetaPatch: Partial<AppData> = {
          lastModified: typeof rootData.lastModified === 'string' ? rootData.lastModified : undefined,
          migrationDone: typeof rootData.migrationDone === 'boolean' ? rootData.migrationDone : undefined,
          settingsUpdatedAt: typeof rootData.settingsUpdatedAt === 'string' ? rootData.settingsUpdatedAt : undefined,
          categoriesUpdatedAt: typeof rootData.categoriesUpdatedAt === 'string' ? rootData.categoriesUpdatedAt : undefined,
          expenseCategoriesUpdatedAt:
            typeof rootData.expenseCategoriesUpdatedAt === 'string'
              ? rootData.expenseCategoriesUpdatedAt
              : undefined,
          onlineAccountsUpdatedAt:
            typeof rootData.onlineAccountsUpdatedAt === 'string' ? rootData.onlineAccountsUpdatedAt : undefined,
          tabPreferencesUpdatedAt:
            typeof rootData.tabPreferencesUpdatedAt === 'string' ? rootData.tabPreferencesUpdatedAt : undefined,
          usersUpdatedAt: typeof rootData.usersUpdatedAt === 'string' ? rootData.usersUpdatedAt : undefined,
          deletedIds: rootNormalizedDeleted,
          deletedInventoryIds: (rootNormalizedDeleted.inventory || []).map(t => t.id),
        };
        if (rootData.settings !== undefined) rootMetaPatch.settings = rootData.settings as ShopSettings;
        if (rootData.categories !== undefined) {
          rootMetaPatch.categories = Array.isArray(rootData.categories)
            ? normalizeCategoriesList(rootData.categories)
            : [];
        }
        if (rootData.expenseCategories !== undefined) {
          rootMetaPatch.expenseCategories = rootData.expenseCategories as string[];
        }
        if (rootData.onlineAccounts !== undefined) {
          rootMetaPatch.onlineAccounts = rootData.onlineAccounts as OnlineAccount[];
        }
        if (rootData.tabPreferences !== undefined) {
          rootMetaPatch.tabPreferences = rootData.tabPreferences as TabPreferences;
        }
        if (rootData.users !== undefined) {
          rootMetaPatch.users = rootData.users as UserAccount[];
        }

        const mergedBeforeRoot = mergeAppData(workingData, rootMetaPatch);
        const mergedTombstonesCount = Object.values(mergedBeforeRoot.deletedIds || {}).reduce(
          (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
          0
        );
        workingData = mergedBeforeRoot;

        if (mergedTombstonesCount > remoteRootTombstonesCount) {
          saveRootConfigToFirestore(
            {
              deletedIds: workingData.deletedIds,
              deletedInventoryIds: workingData.deletedInventoryIds,
            },
            storeId
          ).catch(() => {});
        }
      }

      // Step B: Mark parity V2 cleanly using count checks (never force unbounded 10-collection downloads)
      const v2AlreadyDone = await isParityV2Done(storeId);
      const allowFullScan = Boolean(options?.allowFullScan);

      const specs: Array<{
        key: SyncCollectionKey;
        subCol: string;
        prefix: string;
        getId: (x: any) => string | undefined;
        getTime: (x: any) => string | undefined;
        sortDescBy?: (x: any) => string | undefined;
      }> = [
        { key: 'sales', subCol: SUB_COLLECTIONS.SALES, prefix: 'INV', getId: x => x.invNo, getTime: x => x.updatedAt || x.date, sortDescBy: x => x.date },
        { key: 'inventory', subCol: SUB_COLLECTIONS.INVENTORY, prefix: 'STK', getId: x => x.id, getTime: x => x.updatedAt || x.createdAt },
        { key: 'khata', subCol: SUB_COLLECTIONS.KHATA, prefix: 'KHT', getId: x => x.id, getTime: x => x.updatedAt || x.lastUpdated },
        { key: 'expenses', subCol: SUB_COLLECTIONS.EXPENSES, prefix: 'EXP', getId: x => x.id, getTime: x => x.updatedAt || x.date, sortDescBy: x => x.date },
        { key: 'supplierPurchases', subCol: SUB_COLLECTIONS.PURCHASES, prefix: 'PUR', getId: x => x.id || x.billNo, getTime: x => x.updatedAt || x.reversedAt || x.date, sortDescBy: x => x.date },
        { key: 'dailyClosings', subCol: SUB_COLLECTIONS.DAILY_CLOSINGS, prefix: 'DCL', getId: x => x.id || x.date, getTime: x => x.updatedAt || x.createdAt || x.date, sortDescBy: x => x.date },
        { key: 'salesReturns', subCol: SUB_COLLECTIONS.SALES_RETURNS, prefix: 'RET', getId: x => x.returnNo || x.id, getTime: x => x.updatedAt || x.returnDate, sortDescBy: x => x.returnDate },
        { key: 'stockAdjustments', subCol: SUB_COLLECTIONS.STOCK_ADJUSTMENTS, prefix: 'ADJ', getId: x => x.id, getTime: x => x.updatedAt || x.adjustedAt, sortDescBy: x => x.adjustedAt },
        { key: 'purchasesLedger', subCol: SUB_COLLECTIONS.PURCHASES_LEDGER, prefix: 'PL', getId: x => x.id, getTime: x => x.updatedAt || x.date, sortDescBy: x => x.date },
        { key: 'imeiRecords', subCol: SUB_COLLECTIONS.IMEI_RECORDS, prefix: 'IMEI', getId: x => x.id || x.imei, getTime: x => x.updatedAt || x.createdAt },
      ];

      // Build clean, non-tombstoned local map keyed by Firestore docId for each collection
      const localMapBySpec = new Map<SyncCollectionKey, Map<string, any>>();
      for (const spec of specs) {
        const tombstones = workingData.deletedIds?.[spec.key] || [];
        const rawArr = Array.isArray((workingData as any)[spec.key])
          ? ((workingData as any)[spec.key] as any[])
          : [];
        const docMap = new Map<string, any>();
        for (const item of rawArr) {
          const rawId = spec.getId(item);
          if (!rawId) continue;
          const timeStr = spec.getTime(item);
          if (isItemTombstoned(rawId, timeStr, tombstones)) continue;
          const docId = toValidFirestoreDocId(rawId, spec.prefix);
          const existing = docMap.get(docId);
          if (!existing || parseTimeMs(timeStr) > parseTimeMs(spec.getTime(existing))) {
            docMap.set(docId, item);
          }
        }
        localMapBySpec.set(spec.key, docMap);
      }

      // Step C: Lightweight count check (1 read unit per collection = 10 reads total)
      const sigMap = getPersistedParitySigMap(storeId);
      const countResults = await Promise.all(
        specs.map(async spec => {
          try {
            const colRef = collection(db, STORES_COLLECTION, storeId, spec.subCol);
            const aggSnap = await withReadTimeout(getCountFromServer(colRef), 8000);
            return { spec, cloudCount: aggSnap.data().count as number, ok: true };
          } catch (err: any) {
            if (isQuotaError(err)) {
              setQuotaExceededFlag(true, err, 'read');
            }
            return { spec, cloudCount: -1, ok: false };
          }
        })
      );
      const okCount = countResults.filter(r => r.ok).length;
      if (okCount > 0) recordCloudRead(okCount);
      if (getQuotaExceededFlag()) {
        return noOp('quota_exceeded_on_count');
      }

      const specsToReconcile: Array<{ spec: (typeof specs)[number]; cloudCount: number }> = [];
      const nowMs = Date.now();
      for (const r of countResults) {
        if (!r.ok) {
          hadReadError = true;
          continue;
        }
        // If this collection still has local pending writes waiting to upload, counts will naturally differ — skip until queue clears
        if (pendingSubCols.has(r.spec.subCol)) {
          continue;
        }
        const localCount = localMapBySpec.get(r.spec.key)?.size || 0;
        if (r.cloudCount !== localCount) {
          const sig = `${r.cloudCount}:${localCount}`;
          const prevSig = sigMap.get(r.spec.key);
          if (!allowFullScan && prevSig && prevSig.sig === sig && nowMs - prevSig.at < PARITY_SIG_COOLDOWN_MS) {
            continue;
          }
          specsToReconcile.push({ spec: r.spec, cloudCount: r.cloudCount });
        }
      }

      if (specsToReconcile.length === 0) {
        if (!v2AlreadyDone && !hadReadError) {
          await markParityV2Done(storeId);
        }
        const changedRoot = JSON.stringify(workingData) !== JSON.stringify(currentData);
        if (changedRoot) {
          await saveToIndexedDB(storeId, workingData);
          safeSetLocalStorage(getLocalStorageKey(storeId), workingData);
        }
        return {
          changed: changedRoot,
          data: workingData,
          uploadedCount: 0,
          downloadedCount: 0,
          checkedCollections: specs.length,
        };
      }

      const nowIso = new Date().toISOString();
      const baselineIso = getStoreSyncBaselineIso(storeId);
      const baselineMs = baselineIso ? parseTimeMs(baselineIso) : 0;
      const deltaWindowMs = baselineMs > 0
        ? Math.max(Date.now() - 7 * 24 * 60 * 60 * 1000, baselineMs - 24 * 60 * 60 * 1000)
        : Date.now() - 7 * 24 * 60 * 60 * 1000;
      const deltaWindowIso = new Date(Math.max(0, deltaWindowMs)).toISOString();

      // Step D: Reconcile mismatched collections (background checks avoid multi-collection reads unless cloudCount === 0 or explicit manual sync)
      for (const entry of specsToReconcile) {
        const { spec, cloudCount } = entry;
        if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
          hadReadError = true;
          break;
        }
        if (!options?.force && !allowFullScan && cloudCount > 0) {
          const localSize = localMapBySpec.get(spec.key)?.size || 0;
          sigMap.set(spec.key, { sig: `${cloudCount}:${localSize}`, at: Date.now() });
          continue;
        }
        checkedCollections++;

        const colRef = collection(db, STORES_COLLECTION, storeId, spec.subCol);
        const boundedMode = !allowFullScan && cloudCount > 0;
        let snap: any = null;
        if (cloudCount > 0) {
          const targetQuery = boundedMode
            ? query(colRef, where('updatedAt', '>=', deltaWindowIso), limit(250))
            : colRef;
          try {
            snap = await withReadTimeout(getDocsFromServer(targetQuery), 15000);
          } catch (err: any) {
            if (isQuotaError(err)) {
              setQuotaExceededFlag(true, err, 'read');
              hadReadError = true;
              break;
            }
            try {
              snap = await withReadTimeout(getDocs(targetQuery), 12000);
            } catch (innerErr: any) {
              if (isQuotaError(innerErr)) {
                setQuotaExceededFlag(true, innerErr, 'read');
              }
              hadReadError = true;
              continue;
            }
          }
        }

        const snapFromServer = Boolean(snap && snap.metadata && !snap.metadata.fromCache);
        let readUnits = 0;
        const tombstones = workingData.deletedIds?.[spec.key] || [];
        const cloudByDocId = new Map<string, Record<string, unknown>>();
        const cloudValidItems: any[] = [];
        const staleCloudRefs: Array<{ ref: any; path: string }> = [];

        if (snap && typeof snap.forEach === 'function') {
          snap.forEach((docSnap: any) => {
            const item = docSnap.data() as Record<string, unknown>;
            readUnits += estimateReadUnits(item);
            const rawId = spec.getId(item) || docSnap.id;
            const timeStr = spec.getTime(item);
            if (
              isItemTombstoned(rawId, timeStr, tombstones) ||
              isItemTombstoned(docSnap.id, timeStr, tombstones)
            ) {
              staleCloudRefs.push({
                ref: docSnap.ref,
                path: `${STORES_COLLECTION}/${storeId}/${spec.subCol}/${docSnap.id}`,
              });
              return;
            }
            const rawTs = parseTimeMs(timeStr);
            if (snapFromServer && rawTs > 0) {
              const clampedTs = Math.min(rawTs, Date.now() + 5_000);
              if (clampedTs > maxServerDocMs) maxServerDocMs = clampedTs;
            }
            cloudByDocId.set(docSnap.id, item);
            cloudValidItems.push(item);
          });
          if (snapFromServer) {
            recordCloudRead(Math.max(1, readUnits));
          }
        }

        const localByDocId = localMapBySpec.get(spec.key) || new Map<string, any>();

        // Count items from Cloud that are strictly missing locally
        for (const [docId] of cloudByDocId.entries()) {
          if (!localByDocId.has(docId)) {
            downloadedCount++;
          }
        }

        // Determine missing or newer local items to push to Cloud
        // In bounded mode, only upload items created/updated within the delta window (or all when cloudCount === 0 / allowFullScan)
        const toUpload: Array<{
          docId: string;
          path: string;
          payload: Record<string, unknown>;
          localMergedItem?: any;
        }> = [];

        for (const [docId, localItem] of localByDocId.entries()) {
          const docPath = `${STORES_COLLECTION}/${storeId}/${spec.subCol}/${docId}`;
          const cloudItem = cloudByDocId.get(docId);
          const localMs = parseTimeMs(spec.getTime(localItem));

          if (!cloudItem) {
            if (!boundedMode || localMs >= deltaWindowMs) {
              const stableTs = spec.getTime(localItem) || nowIso;
              toUpload.push({
                docId,
                path: docPath,
                payload: { ...localItem, updatedAt: stableTs },
                localMergedItem: { ...localItem, updatedAt: stableTs },
              });
            }
            continue;
          }

          if (spec.key === 'khata') {
            const localCust = localItem as KhataCustomer;
            const cloudCust = cloudItem as unknown as KhataCustomer;
            const mergedCust = mergeKhataCustomerRecords(localCust, cloudCust, true);
            const cloudHistLen = Array.isArray(cloudCust.history) ? cloudCust.history.length : 0;
            const cloudDelLen = Array.isArray(cloudCust.deletedTxIds) ? cloudCust.deletedTxIds.length : 0;
            const mergedHistLen = Array.isArray(mergedCust.history) ? mergedCust.history.length : 0;
            const mergedDelLen = Array.isArray(mergedCust.deletedTxIds) ? mergedCust.deletedTxIds.length : 0;
            const cloudMs = parseTimeMs(spec.getTime(cloudCust));
            if (
              localMs > cloudMs + 5_000 ||
              mergedHistLen > cloudHistLen ||
              mergedDelLen > cloudDelLen
            ) {
              const nextCust = { ...mergedCust, updatedAt: nowIso };
              toUpload.push({
                docId,
                path: docPath,
                payload: nextCust as unknown as Record<string, unknown>,
                localMergedItem: nextCust,
              });
            }
          } else {
            const cloudMs = parseTimeMs(spec.getTime(cloudItem));
            if (localMs > cloudMs + 5_000) {
              toUpload.push({
                docId,
                path: docPath,
                payload: { ...localItem, updatedAt: nowIso },
                localMergedItem: { ...localItem, updatedAt: nowIso },
              });
            }
          }
        }

        // Prepare batch operations (offloading inline photos on media collections)
        const batchOps: Array<{
          kind: 'set' | 'delete';
          ref: any;
          path: string;
          rawPayload?: Record<string, unknown>;
          firestorePayload?: Record<string, unknown>;
          byteSize: number;
        }> = [];

        for (const stale of staleCloudRefs) {
          batchOps.push({
            kind: 'delete',
            ref: stale.ref,
            path: stale.path,
            byteSize: 128,
          });
        }

        for (const up of toUpload) {
          let processedPayload: Record<string, unknown> = up.payload;
          if (spec.key === 'inventory') {
            processedPayload = await offloadInlineFieldsToMedia(storeId, processedPayload, [
              { field: 'image', mediaIdField: 'imageMediaId', hashField: 'imageHash', mediaDocId: `${up.docId}_img` },
              {
                field: 'purchasedCustomerImage',
                mediaIdField: 'purchasedCustomerImageMediaId',
                hashField: 'purchasedCustomerImageHash',
                mediaDocId: `${up.docId}_cust`,
              },
            ]);
          } else if (spec.key === 'khata') {
            processedPayload = await offloadInlineFieldsToMedia(storeId, processedPayload, [
              { field: 'image', mediaIdField: 'imageMediaId', hashField: 'imageHash', mediaDocId: `${up.docId}_img` },
            ]);
          } else if (spec.key === 'expenses') {
            processedPayload = await offloadInlineFieldsToMedia(storeId, processedPayload, [
              { field: 'image', mediaIdField: 'imageMediaId', hashField: 'imageHash', mediaDocId: `${up.docId}_img` },
            ]);
          } else if (spec.key === 'supplierPurchases') {
            processedPayload = await offloadInlineFieldsToMedia(storeId, processedPayload, [
              {
                field: 'invoiceImage',
                mediaIdField: 'invoiceImageMediaId',
                hashField: 'invoiceImageHash',
                mediaDocId: `${up.docId}_inv`,
              },
            ]);
          }

          processedPayload = await shrinkMediaFieldsUnderLimit(processedPayload);
          const rawCopy = { ...processedPayload };
          const deleteFields = rawCopy._deleteFields;
          delete rawCopy._deleteFields;
          const sanitized = sanitizeForFirestore(rawCopy) as Record<string, unknown>;
          if (deleteFields !== undefined) sanitized._deleteFields = deleteFields;
          const fitted = fitFirestorePayloadUnder1MiB(sanitized);
          const firestorePayload = applyFirestoreDeleteFields(fitted);

          batchOps.push({
            kind: 'set',
            ref: doc(db, STORES_COLLECTION, storeId, spec.subCol, up.docId),
            path: up.path,
            rawPayload: processedPayload,
            firestorePayload,
            byteSize: estimateJsonByteSize(fitted),
          });
        }

        // Chunk by both count (<=120) and bytes (<=450KB)
        const opChunks: Array<typeof batchOps> = [];
        let curChunk: typeof batchOps = [];
        let curBytes = 0;
        for (const bop of batchOps) {
          if (curChunk.length >= 120 || (curChunk.length > 0 && curBytes + bop.byteSize > 450_000)) {
            opChunks.push(curChunk);
            curChunk = [];
            curBytes = 0;
          }
          curChunk.push(bop);
          curBytes += bop.byteSize;
        }
        if (curChunk.length > 0) opChunks.push(curChunk);

        for (let ci = 0; ci < opChunks.length; ci++) {
          const chunk = opChunks[ci];
          try {
            if ((typeof navigator !== 'undefined' && !navigator.onLine) || getQuotaExceededFlag()) {
              throw new Error('Offline or quota cooldown');
            }
            const batch = writeBatch(db);
            for (const bop of chunk) {
              if (bop.kind === 'delete') {
                batch.delete(bop.ref);
              } else if (bop.firestorePayload) {
                batch.set(bop.ref, bop.firestorePayload, { merge: true });
              }
            }
            await awaitWriteWithQuotaAndTimeout(batch.commit(), 25000);
            recordCloudWrite(chunk.length);
            uploadedCount += chunk.filter(b => b.kind === 'set').length;
          } catch (writeErr: any) {
            const msg = writeErr instanceof Error ? writeErr.message : String(writeErr);
            if (isQuotaError(writeErr)) setQuotaExceededFlag(true, writeErr, 'write');
            const remainingOpsToQueue = opChunks.slice(ci).flat();
            await enqueuePendingWritesBatch(
              remainingOpsToQueue.map(rem => ({
                op: rem.kind,
                path: rem.path,
                ...(rem.kind === 'set' ? { data: rem.rawPayload, merge: true } : {}),
                lastError: `Cloud parity sync queued: ${msg}`,
              })),
              true
            );
            break;
          }
        }

        // Protect any doc still sitting in pending writes from being overwritten by older cloud doc
        const safeCloudValidItems = cloudValidItems.filter(item => {
          const rawId = spec.getId(item);
          if (!rawId) return true;
          const docId = toValidFirestoreDocId(rawId, spec.prefix);
          const docPath = `${STORES_COLLECTION}/${storeId}/${spec.subCol}/${docId}`;
          return !remainingPendingPaths.has(docPath);
        });

        // Merge cloud records into workingData (and keep bumped updatedAt on uploaded records)
        const uploadedPatchItems = toUpload
          .map(u => u.localMergedItem)
          .filter(Boolean);
        workingData = mergeAppData(workingData, {
          lastModified: workingData.lastModified,
          deletedIds: workingData.deletedIds,
          deletedInventoryIds: workingData.deletedInventoryIds,
          [spec.key]: [...safeCloudValidItems, ...uploadedPatchItems],
        });

        if (spec.sortDescBy && Array.isArray((workingData as any)[spec.key])) {
          ((workingData as any)[spec.key] as any[]).sort(
            (a, b) => parseTimeMs(spec.sortDescBy!(b)) - parseTimeMs(spec.sortDescBy!(a))
          );
        }

        const postLocalCount = Array.isArray((workingData as any)[spec.key])
          ? ((workingData as any)[spec.key] as any[]).length
          : 0;
        sigMap.set(spec.key, {
          sig: `${cloudCount}:${localByDocId.size}`,
          at: Date.now(),
        });
        if (postLocalCount !== localByDocId.size) {
          sigMap.set(spec.key, {
            sig: `${cloudCount}:${postLocalCount}`,
            at: Date.now(),
          });
        }
      }

      savePersistedParitySigMap(storeId, sigMap);
      workingData = applyOfflineJournalToData(workingData, storeId);

      const finalChanged =
        uploadedCount > 0 ||
        downloadedCount > 0 ||
        JSON.stringify(workingData) !== JSON.stringify(currentData);

      if (finalChanged) {
        await saveToIndexedDB(storeId, workingData);
        safeSetLocalStorage(getLocalStorageKey(storeId), workingData);
      }

      if (maxServerDocMs > 0) {
        setStoreSyncBaselineIso(storeId, new Date(maxServerDocMs).toISOString());
      } else if (!v2AlreadyDone && !hadReadError) {
        setStoreSyncBaselineIso(storeId, new Date(Math.max(0, Date.now() - 15_000)).toISOString());
      }

      if (!v2AlreadyDone && !hadReadError) {
        await markParityV2Done(storeId);
      }

      return {
        changed: finalChanged,
        data: workingData,
        uploadedCount,
        downloadedCount,
        checkedCollections,
      };
    } catch (err: any) {
      if (isQuotaError(err)) {
        setQuotaExceededFlag(true, err, 'read');
      }
      console.warn('Cloud parity reconcile notice:', err);
      return {
        changed: false,
        data: workingData,
        uploadedCount,
        downloadedCount,
        checkedCollections,
        skippedReason: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const promise = run();
  inFlightParityByStore.set(storeId, promise);
  try {
    return await promise;
  } finally {
    if (inFlightParityByStore.get(storeId) === promise) {
      inFlightParityByStore.delete(storeId);
    }
  }
}



