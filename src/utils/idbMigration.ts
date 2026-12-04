import { AppData, DailyBackupSnapshot, PendingWriteOp, UserAccount } from '../types';
import { canonicalizeUsedCategoriesData } from './imeiManager';
import {
  CURRENT_BACKUP_VERSION,
  DEFAULT_STORE_ID,
  IDB_BACKUPS_STORE,
  IDB_MIGRATION_META_STORE,
  IDB_PENDING_WRITES_STORE,
  IDB_STORE_NAME,
  MEDIA_OFFLOAD_DONE_PREFIX,
  USERS_LAST_SYNC_STORAGE_KEY,
  applyOfflineJournalToData,
  deriveCursorFromLocalData,
  getActiveStoreId,
  getIDB,
  getLocalStorageKey,
  getStoreSyncBaselineIso,
  hydrateSyncBaselineFromIDB,
  initialCleanData,
  loadFromIndexedDB,
  loadStoredData,
  markParityV2Done,
  mergeAppData,
  normalizeDeletedIds,
  parseTimeMs,
  pruneAndDeduplicatePendingWrites,
  readPersistedLastParityAt,
  safeSetLocalStorage,
  saveToIndexedDB,
  setStoreSyncBaselineIso,
  toValidFirestoreDocId,
  validateBackupData,
  writePersistedLastParityAt,
} from './storage';

export const STRUCTURAL_MIGRATION_VERSION = 4;

export type SyncDecision = 'skip_cloud_full_sync' | 'initial_cloud_bootstrap';

export interface IdbStructuralMigrationMeta {
  id: string;
  storeId: string;
  schemaVersion: number;
  migratedAt: string;
  hasPersistentOfflineData: boolean;
  syncDecision: SyncDecision;
  pendingWritesCount: number;
  backupCount: number;
  derivedBaselineIso: string | null;
  migratedFlags: string[];
  recordCounts: {
    inventory: number;
    sales: number;
    khata: number;
    expenses: number;
    supplierPurchases: number;
    salesReturns: number;
    purchasesLedger: number;
    dailyClosings: number;
    imeiRecords: number;
    users: number;
  };
}

export interface IdbStructuralMigrationResult {
  storeId: string;
  schemaVersion: number;
  migrated: boolean;
  hasPersistentOfflineData: boolean;
  hasAnyLocalData: boolean;
  idbData: AppData | null;
  mergedLocalData: AppData;
  cachedUsers: UserAccount[];
  pendingWritesCount: number;
  backupCount: number;
  derivedBaselineIso: string | null;
  syncDecision: SyncDecision;
  migratedFlags: string[];
}

const inFlightMigrationByStore = new Map<string, Promise<IdbStructuralMigrationResult>>();

function countBusinessRecords(data?: Partial<AppData> | null): number {
  if (!data) return 0;
  return (
    (data.inventory?.length || 0) +
    (data.sales?.length || 0) +
    (data.khata?.length || 0) +
    (data.expenses?.length || 0) +
    (data.supplierPurchases?.length || 0) +
    (data.salesReturns?.length || 0) +
    (data.purchasesLedger?.length || 0) +
    (data.dailyClosings?.length || 0) +
    (data.imeiRecords?.length || 0)
  );
}

function hasAnyOversizedInlineMedia(data?: Partial<AppData> | null): boolean {
  if (!data) return false;
  const isInlineBig = (v?: string): boolean => typeof v === 'string' && v.startsWith('data:') && v.length > 2048;

  if (data.settings) {
    if (
      isInlineBig(data.settings.logo) ||
      isInlineBig(data.settings.shopLogo) ||
      isInlineBig(data.settings.invoiceLogo) ||
      isInlineBig(data.settings.loginPageLogo)
    ) {
      return true;
    }
  }
  if ((data.inventory || []).some(i => isInlineBig(i?.image) || isInlineBig(i?.purchasedCustomerImage))) {
    return true;
  }
  if ((data.khata || []).some(k => isInlineBig(k?.image))) {
    return true;
  }
  if ((data.expenses || []).some(e => isInlineBig(e?.image))) {
    return true;
  }
  if ((data.supplierPurchases || []).some(p => isInlineBig(p?.invoiceImage))) {
    return true;
  }
  return false;
}

function deduplicateUsersList(users: UserAccount[]): UserAccount[] {
  const map = new Map<string, UserAccount>();
  const seenAdminEmails = new Set<string>();
  const sorted = [...users].sort((a, b) => {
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
      if (em && seenAdminEmails.has(em)) continue;
      if (em) seenAdminEmails.add(em);
    }
    map.set(u.id, u);
  }
  return Array.from(map.values());
}

/**
 * Pure IndexedDB (0 Firestore reads) inspection of cached user accounts.
 * Used by AuthScreen before falling back to cloud user queries.
 */
export async function getCachedUsersFromIndexedDB(targetStoreId?: string): Promise<UserAccount[]> {
  const rawSid = targetStoreId || getActiveStoreId() || DEFAULT_STORE_ID;
  const safeSid = toValidFirestoreDocId(rawSid, 'STR');
  const candidateStoreIds = Array.from(new Set([rawSid, safeSid, DEFAULT_STORE_ID])).filter(Boolean);
  const collected: UserAccount[] = [];

  try {
    const idb = await getIDB();
    for (const sid of candidateStoreIds) {
      const rec = (await idb.get(IDB_STORE_NAME, sid)) as { data?: Partial<AppData> } | undefined;
      if (rec?.data?.users && Array.isArray(rec.data.users)) {
        collected.push(...rec.data.users);
      }
    }

    if (collected.length === 0) {
      const allStoreRows = (await idb.getAll(IDB_STORE_NAME)) as Array<{
        storeId?: string;
        data?: Partial<AppData>;
      }>;
      for (const row of allStoreRows) {
        if (!row?.storeId || row.storeId.startsWith('__')) continue;
        if (row.data?.users && Array.isArray(row.data.users)) {
          collected.push(...row.data.users);
        }
      }
    }
  } catch {
    // ignore IndexedDB inspection failure
  }

  try {
    const localMirror = loadStoredData(rawSid);
    if (Array.isArray(localMirror.users)) {
      collected.push(...localMirror.users);
    }
  } catch {
    // ignore
  }

  return deduplicateUsersList(collected);
}

/**
 * Structural IndexedDB migration and pre-sync persistence gate.
 * Always runs locally (0 Firestore reads, zero data deletion) BEFORE login triggers
 * any cloud fetch or real-time listener attachment.
 */
export async function runStructuralIdbMigration(
  targetStoreId?: string,
  options?: {
    currentState?: AppData;
    authenticatedUser?: UserAccount;
  }
): Promise<IdbStructuralMigrationResult> {
  const rawStoreId = (targetStoreId || getActiveStoreId() || DEFAULT_STORE_ID).trim() || DEFAULT_STORE_ID;
  const safeStoreId = toValidFirestoreDocId(rawStoreId, 'STR');
  const dedupeKey = `${rawStoreId}::${options?.authenticatedUser?.id || 'anon'}`;

  const inFlight = inFlightMigrationByStore.get(dedupeKey);
  if (inFlight) {
    return inFlight;
  }

  const execute = async (): Promise<IdbStructuralMigrationResult> => {
    const migratedFlags: string[] = [];
    let shouldPersistIdb = false;
    let idbData: AppData | null = null;
    let backupCount = 0;
    let pendingWritesCount = 0;

    // 1. Hydrate sync cursor from IndexedDB (__sync_meta_*) into localStorage if localStorage was wiped
    const existingCursor = await hydrateSyncBaselineFromIDB(rawStoreId).catch(() => null);
    if (existingCursor) {
      migratedFlags.push('hydrated_sync_cursor');
    }

    // 2. Inspect IndexedDB store_data, legacy keys, backups, and pending_writes
    try {
      const idb = await getIDB();

      // Primary store_data lookup (also check safeStoreId if distinct)
      idbData = await loadFromIndexedDB(rawStoreId);
      if (!idbData && safeStoreId !== rawStoreId) {
        idbData = await loadFromIndexedDB(safeStoreId);
        if (idbData) {
          shouldPersistIdb = true;
          migratedFlags.push('normalized_store_key');
        }
      }

      // Non-destructive scan of alternate/legacy store_data records ONLY when primary store_data is empty
      if (!idbData || countBusinessRecords(idbData) === 0) {
        const allRows = (await idb.getAll(IDB_STORE_NAME)) as Array<{
          storeId?: string;
          data?: unknown;
        }>;
        const extraCandidates = [
          DEFAULT_STORE_ID,
          options?.authenticatedUser?.id,
          options?.authenticatedUser?.storeId,
          ...allRows
            .map(r => r?.storeId)
            .filter((sid): sid is string => Boolean(sid && !sid.startsWith('__') && sid !== rawStoreId)),
        ].filter((sid): sid is string => Boolean(sid));

        for (const legacySid of Array.from(new Set(extraCandidates))) {
          const row = allRows.find(r => r?.storeId === legacySid);
          if (!row?.data) continue;
          const validation = validateBackupData(row.data);
          if (!validation.valid || !validation.data) continue;
          if (countBusinessRecords(validation.data) > 0 || (validation.data.users?.length || 0) > 0) {
            idbData = idbData ? mergeAppData(idbData, validation.data) : validation.data;
            shouldPersistIdb = true;
            migratedFlags.push(`migrated_legacy_store_record:${legacySid}`);
          }
        }
      }

      // Inspect daily automatic backups store in IndexedDB
      const allBackups = (await idb.getAll(IDB_BACKUPS_STORE)) as DailyBackupSnapshot[];
      const matchingBackups = (allBackups || [])
        .filter(
          b =>
            b &&
            b.data &&
            (b.storeId === rawStoreId ||
              b.storeId === safeStoreId ||
              b.storeId === DEFAULT_STORE_ID)
        )
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      backupCount = matchingBackups.length;

      if ((!idbData || countBusinessRecords(idbData) === 0) && matchingBackups.length > 0) {
        for (const snap of matchingBackups) {
          const v = validateBackupData(snap.data);
          if (v.valid && v.data && countBusinessRecords(v.data) > 0) {
            idbData = idbData ? mergeAppData(idbData, v.data) : v.data;
            shouldPersistIdb = true;
            migratedFlags.push('restored_from_idb_backup');
            break;
          }
        }
      }

      // Inspect pending_writes queue before any sync trigger
      const pendingOps = (await idb.getAll(IDB_PENDING_WRITES_STORE)) as PendingWriteOp[];
      pendingWritesCount = Array.isArray(pendingOps) ? pendingOps.length : 0;
    } catch (err) {
      console.warn('Structural IDB inspection notice:', err);
    }

    // 3. Merge IndexedDB data with localStorage mirror, offline sale journal, and current in-memory state
    const localMirrorData = loadStoredData(rawStoreId);
    let merged: AppData = { ...initialCleanData, ...localMirrorData };

    if (idbData) {
      merged = mergeAppData(localMirrorData, idbData);
    }

    if (options?.currentState) {
      const stateHasRecords =
        countBusinessRecords(options.currentState) > 0 ||
        (options.currentState.users?.length || 0) > 0;
      if (stateHasRecords) {
        merged = mergeAppData(merged, options.currentState);
      }
    }

    merged = applyOfflineJournalToData(merged, rawStoreId);

    // 4. Structural schema upgrades (non-destructive, idempotent)
    const preBackupVersion = idbData?.backupVersion ?? 1;
    if (preBackupVersion < CURRENT_BACKUP_VERSION) {
      migratedFlags.push(`upgraded_backup_v${preBackupVersion}_to_v${CURRENT_BACKUP_VERSION}`);
      shouldPersistIdb = true;
    }

    const canon = canonicalizeUsedCategoriesData(merged);
    if (canon.changed) {
      merged = canon.nextData;
      shouldPersistIdb = true;
      migratedFlags.push('canonicalized_used_categories');
    }

    const normalizedDeleted = normalizeDeletedIds(merged);
    const normalizedDeletedInv = (normalizedDeleted.inventory || []).map(t => t.id);
    if (
      JSON.stringify(normalizedDeleted) !== JSON.stringify(merged.deletedIds || {}) ||
      JSON.stringify(normalizedDeletedInv) !== JSON.stringify(merged.deletedInventoryIds || [])
    ) {
      merged = {
        ...merged,
        deletedIds: normalizedDeleted,
        deletedInventoryIds: normalizedDeletedInv,
      };
      shouldPersistIdb = true;
      migratedFlags.push('normalized_tombstones');
    }

    const dedupedUsers = deduplicateUsersList(merged.users || []);
    if (dedupedUsers.length !== (merged.users || []).length) {
      merged = {
        ...merged,
        users: dedupedUsers,
      };
      shouldPersistIdb = true;
      migratedFlags.push('deduplicated_users');
    }

    merged = {
      ...merged,
      backupVersion: CURRENT_BACKUP_VERSION,
      lastModified: merged.lastModified || new Date().toISOString(),
    };

    // Prune stale/duplicate pending writes using consolidated local state
    if (pendingWritesCount > 0) {
      const prunedCount = await pruneAndDeduplicatePendingWrites(merged).catch(() => 0);
      if (prunedCount > 0) {
        migratedFlags.push(`pruned_pending_writes:${prunedCount}`);
        try {
          const idb = await getIDB();
          const remaining = (await idb.getAll(IDB_PENDING_WRITES_STORE)) as PendingWriteOp[];
          pendingWritesCount = Array.isArray(remaining) ? remaining.length : 0;
        } catch {
          // ignore
        }
      }
    }

    // 5. Evaluate whether IndexedDB holds persistent offline data
    const idbRecordCount = countBusinessRecords(idbData);
    const mergedRecordCount = countBusinessRecords(merged);
    const hasPersistentOfflineData =
      idbRecordCount > 0 ||
      pendingWritesCount > 0 ||
      backupCount > 0 ||
      Boolean(idbData?.migrationDone && (idbData.users?.length || 0) > 0);
    const hasAnyLocalData = hasPersistentOfflineData || mergedRecordCount > 0;

    // 6. Restore monotonic sync cursor & quota-shield flags when local persistent data exists
    const derivedBaselineIso = deriveCursorFromLocalData(merged);
    const currentCursor = getStoreSyncBaselineIso(rawStoreId);
    if ((hasPersistentOfflineData || hasAnyLocalData) && !currentCursor) {
      const safeRestoredCursor =
        derivedBaselineIso ||
        (merged.lastModified && parseTimeMs(merged.lastModified) > 0
          ? new Date(Math.max(0, Math.min(parseTimeMs(merged.lastModified), Date.now()) - 5 * 60 * 1000)).toISOString()
          : new Date(Math.max(0, Date.now() - 6 * 60 * 60 * 1000)).toISOString());
      setStoreSyncBaselineIso(rawStoreId, safeRestoredCursor);
      migratedFlags.push('restored_sync_cursor_from_idb');
    }

    if (dedupedUsers.length > 0) {
      try {
        if (!localStorage.getItem(USERS_LAST_SYNC_STORAGE_KEY)) {
          localStorage.setItem(USERS_LAST_SYNC_STORAGE_KEY, String(Date.now()));
          migratedFlags.push('restored_users_sync_gate');
        }
      } catch {
        // ignore
      }
    }

    if (hasPersistentOfflineData) {
      try {
        if (!hasAnyOversizedInlineMedia(merged)) {
          if (localStorage.getItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${safeStoreId}`) !== '1') {
            localStorage.setItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${safeStoreId}`, '1');
            migratedFlags.push('marked_media_offload_clean');
          }
        }
      } catch {
        // ignore
      }

      if (merged.migrationDone) {
        markParityV2Done(safeStoreId).catch(() => {});
      }

      if (readPersistedLastParityAt(safeStoreId) === 0) {
        writePersistedLastParityAt(safeStoreId, Date.now());
        migratedFlags.push('initialized_parity_cooldown');
      }
    }

    const syncDecision: SyncDecision =
      hasPersistentOfflineData || (Boolean(getStoreSyncBaselineIso(rawStoreId)) && hasAnyLocalData)
        ? 'skip_cloud_full_sync'
        : 'initial_cloud_bootstrap';

    // 7. Persist upgraded IDB snapshot (if modified) & write structural migration receipt
    if (shouldPersistIdb && hasAnyLocalData) {
      await saveToIndexedDB(rawStoreId, merged);
      safeSetLocalStorage(getLocalStorageKey(rawStoreId), merged);
    }

    const metaRecord: IdbStructuralMigrationMeta = {
      id: `structural_v${STRUCTURAL_MIGRATION_VERSION}_${safeStoreId}`,
      storeId: rawStoreId,
      schemaVersion: STRUCTURAL_MIGRATION_VERSION,
      migratedAt: new Date().toISOString(),
      hasPersistentOfflineData,
      syncDecision,
      pendingWritesCount,
      backupCount,
      derivedBaselineIso,
      migratedFlags,
      recordCounts: {
        inventory: merged.inventory?.length || 0,
        sales: merged.sales?.length || 0,
        khata: merged.khata?.length || 0,
        expenses: merged.expenses?.length || 0,
        supplierPurchases: merged.supplierPurchases?.length || 0,
        salesReturns: merged.salesReturns?.length || 0,
        purchasesLedger: merged.purchasesLedger?.length || 0,
        dailyClosings: merged.dailyClosings?.length || 0,
        imeiRecords: merged.imeiRecords?.length || 0,
        users: dedupedUsers.length,
      },
    };

    try {
      const idb = await getIDB();
      await idb.put(IDB_MIGRATION_META_STORE, metaRecord);
    } catch {
      // non-fatal if metadata write is blocked
    }

    return {
      storeId: rawStoreId,
      schemaVersion: STRUCTURAL_MIGRATION_VERSION,
      migrated: migratedFlags.length > 0,
      hasPersistentOfflineData,
      hasAnyLocalData,
      idbData,
      mergedLocalData: merged,
      cachedUsers: dedupedUsers,
      pendingWritesCount,
      backupCount,
      derivedBaselineIso,
      syncDecision,
      migratedFlags,
    };
  };

  const promise = execute().finally(() => {
    if (inFlightMigrationByStore.get(dedupeKey) === promise) {
      inFlightMigrationByStore.delete(dedupeKey);
    }
  });
  inFlightMigrationByStore.set(dedupeKey, promise);
  return promise;
}

/**
 * Stamps IndexedDB + localStorage metadata immediately after a new device's
 * initial cloud bootstrap completes, locking subsequent logins into incremental-only sync.
 */
export async function markCloudBootstrapCompleted(
  targetStoreId: string,
  bootstrapData: AppData
): Promise<void> {
  const rawStoreId = (targetStoreId || DEFAULT_STORE_ID).trim() || DEFAULT_STORE_ID;
  const safeStoreId = toValidFirestoreDocId(rawStoreId, 'STR');

  await saveToIndexedDB(rawStoreId, bootstrapData);
  safeSetLocalStorage(getLocalStorageKey(rawStoreId), bootstrapData);
  writePersistedLastParityAt(safeStoreId, Date.now());
  await markParityV2Done(safeStoreId).catch(() => {});

  try {
    if ((bootstrapData.users?.length || 0) > 0) {
      localStorage.setItem(USERS_LAST_SYNC_STORAGE_KEY, String(Date.now()));
    }
    if (!hasAnyOversizedInlineMedia(bootstrapData)) {
      localStorage.setItem(`${MEDIA_OFFLOAD_DONE_PREFIX}${safeStoreId}`, '1');
    }
  } catch {
    // ignore
  }

  const derivedBaselineIso = deriveCursorFromLocalData(bootstrapData);
  if (!getStoreSyncBaselineIso(rawStoreId) && derivedBaselineIso) {
    setStoreSyncBaselineIso(rawStoreId, derivedBaselineIso);
  }

  try {
    const idb = await getIDB();
    const metaRecord: IdbStructuralMigrationMeta = {
      id: `structural_v${STRUCTURAL_MIGRATION_VERSION}_${safeStoreId}`,
      storeId: rawStoreId,
      schemaVersion: STRUCTURAL_MIGRATION_VERSION,
      migratedAt: new Date().toISOString(),
      hasPersistentOfflineData: countBusinessRecords(bootstrapData) > 0 || Boolean(bootstrapData.migrationDone),
      syncDecision: 'skip_cloud_full_sync',
      pendingWritesCount: 0,
      backupCount: 0,
      derivedBaselineIso,
      migratedFlags: ['cloud_bootstrap_completed'],
      recordCounts: {
        inventory: bootstrapData.inventory?.length || 0,
        sales: bootstrapData.sales?.length || 0,
        khata: bootstrapData.khata?.length || 0,
        expenses: bootstrapData.expenses?.length || 0,
        supplierPurchases: bootstrapData.supplierPurchases?.length || 0,
        salesReturns: bootstrapData.salesReturns?.length || 0,
        purchasesLedger: bootstrapData.purchasesLedger?.length || 0,
        dailyClosings: bootstrapData.dailyClosings?.length || 0,
        imeiRecords: bootstrapData.imeiRecords?.length || 0,
        users: bootstrapData.users?.length || 0,
      },
    };
    await idb.put(IDB_MIGRATION_META_STORE, metaRecord);
  } catch {
    // ignore
  }
}
