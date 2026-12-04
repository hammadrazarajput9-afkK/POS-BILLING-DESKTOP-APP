import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  AppData,
  ShopSettings,
  ActivityLog,
  ExpenseItem,
  DailyClosingRecord,
  OnlineAccount,
  SupplierPurchase,
  PurchaseItem,
  InventoryItem,
  MobileVariant,
  UserAccount,
  SyncCollectionKey,
  KhataCustomer,
  RolePermissions,
} from './types';
import { hasPermission, getEffectiveRolePermissions } from './utils/permissions';
import {
  loadStoredData,
  saveStoredData,
  loadFromIndexedDB,
  saveAppDataToFirestore,
  defaultExpenseCategories,
  migrateAndInitializeData,
  saveExpenseItemToFirestore,
  deleteExpenseItemFromFirestore,
  saveRootConfigToFirestore,
  saveActivityLogToFirestore,
  saveUserToFirestore,
  setActiveStoreId,
  saveCurrentSession,
  getSavedSessionUser,
  getSessionExpirationTimestamp,
  getStoreSyncBaselineIso,
  setStoreSyncBaselineIso,
  deriveCursorFromLocalData,
  reconcileStoreWithCloudParity,
  computeMediaHash,
  fetchMediaDocIfMissing,
  fetchBrandLogosIfMissing,
  offloadExistingInlinePhotosOnce,
  SESSION_STORAGE_KEY,
  clearCurrentSession,
  loadAppDataFromFirestoreWithMeta,
  reconcileWithAuthoritativeCloud,
  getPendingWrites,
  clearActivitiesFromFirestore,
  subscribeToStoreFullData,
  saveInventoryItemToFirestore,
  savePurchaseToFirestore,
  saveDailyClosingToFirestore,
  deleteDailyClosingFromFirestore,
  savePurchasesLedgerBatchToFirestore,
  saveImeiRecordsBatchToFirestore,
  mergeAppData,
  mergeKhataCustomerRecords,
  recoverAllMissingStoreData,
  addTombstonesToMap,
  removeTombstoneFromMap,
  isItemTombstoned,
  processPendingWritesQueue,
  hasPendingWriteForCollectionDoc,
  clearOfflineSaleJournal,
  enqueuePreservedLocalSalesIfMissingFromCloud,
  pruneAndDeduplicatePendingWrites,
  registerInFlightCloudSync,
  unregisterInFlightCloudSync,
  toValidFirestoreDocId,
  CollectionDeltaEvent,
  DEFAULT_STORE_ID,
} from './utils/storage';
import {
  runStructuralIdbMigration,
  markCloudBootstrapCompleted,
} from './utils/idbMigration';
import { getQuotaExceededFlag, getDailyCloudUsage } from './utils/firebase';
import {
  recordImeisReversed,
  recordImeisAvailable,
  diffChangedImeiRecords,
  isUsedCategory,
  resolveUsedCategoryName,
  canonicalizeUsedCategoriesData,
  extractItemImeis,
  getActiveSoldImeiMap,
  repairSoldImeiConsistency,
} from './utils/imeiManager';
import { generateEntityId } from './utils/id';
import { ToastProvider, useToast } from './components/Toast';
import { FormDraftProvider } from './context/FormDraftContext';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { AuthScreen } from './components/AuthScreen';
import { DashboardTab } from './components/DashboardTab';
import { PosTab } from './components/PosTab';
import { InventoryTab } from './components/InventoryTab';
import { PurchasesTab } from './components/PurchasesTab';
import { BarcodeGenerator } from './components/BarcodeGenerator';
import { KhataTab } from './components/KhataTab';
import { ExpensesTab } from './components/ExpensesTab';
import { ReportsTab } from './components/ReportsTab';
import { ActivityCenterTab } from './components/ActivityCenterTab';
import { ReceiptModal } from './components/ReceiptModal';
import { SalesReturnModal } from './components/SalesReturnModal';
import { StockModal } from './components/StockModal';
import { AddKhataModal, SettleKhataModal } from './components/KhataModal';
import { ExpenseModal } from './components/ExpenseModal';
import { ExpenseCategoryModal } from './components/ExpenseCategoryModal';
import { Settings } from './components/Settings';
import { DailyClosingTab } from './components/DailyClosingTab';
import { TabSettingsModal } from './components/TabSettingsModal';
import { PdfExportModal } from './components/PdfExportModal';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { MobileHomeLauncher } from './components/MobileHomeLauncher';
import { UsedMobilesModal } from './components/UsedMobilesModal';

// Modular Custom Hooks
import { useSales } from './hooks/useSales';
import { useInventory } from './hooks/useInventory';
import { useKhata } from './hooks/useKhata';
import { useCashDrawer } from './utils/useCashDrawer';

const isTabAllowed = (tab: string, perms: RolePermissions): boolean => {
  switch (tab) {
    case 'home':
      return true;
    case 'dashboard':
      return perms.canViewDashboard;
    case 'pos':
      return perms.canCreateSale;
    case 'inventory':
      return perms.canViewInventory;
    case 'barcode':
      return perms.canViewInventory && perms.canUseBarcodeGenerator !== false;
    case 'purchases':
      return perms.canManagePurchases;
    case 'khata':
      return perms.canManageKhata;
    case 'expenses':
      return perms.canManageExpenses;
    case 'dailyClosing':
      return perms.canManageDailyClosing;
    case 'reports':
      return perms.canViewReports;
    case 'activity':
      return perms.canViewAuditLogs;
    case 'settings':
      return perms.canChangeSettings;
    default:
      return true;
  }
};

const getFirstAllowedDesktopTab = (perms: RolePermissions): string => {
  const priority = [
    'dashboard',
    'pos',
    'inventory',
    'khata',
    'purchases',
    'expenses',
    'dailyClosing',
    'reports',
    'activity',
    'settings',
  ];
  return priority.find(t => isTabAllowed(t, perms)) || 'pos';
};

function AppContent() {
  const { showToast } = useToast();
  const [data, setData] = useState<AppData>(() => loadStoredData());
  const dataRef = useRef<AppData>(data);
  dataRef.current = data;
  const effectivePermissions = useMemo(
    () => getEffectiveRolePermissions(data.currentRole || 'admin', data.settings?.salesmanPermissions),
    [data.currentRole, data.settings?.salesmanPermissions]
  );
  const [activeTab, setActiveTab] = useState<string>(() =>
    typeof window !== 'undefined' && window.innerWidth < 1024 ? 'home' : 'dashboard'
  );
  const [isMenuOpen, setIsMenuOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  // PDF Export Modal state
  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [pdfModalTab, setPdfModalTab] = useState<
    'sales' | 'inventory' | 'khata' | 'expenses' | 'activity' | 'dailyClosing' | 'purchases'
  >('sales');
  const [pdfModalCategory, setPdfModalCategory] = useState<string>('all');

  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseCategoryModalOpen, setExpenseCategoryModalOpen] = useState(false);
  const [tabSettingsModalOpen, setTabSettingsModalOpen] = useState(false);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleGmpQuota = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleGmpQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleGmpQuota);
  }, []);

  // Centralized Activity Logger
  const logActivity = useCallback(
    (
      category: ActivityLog['category'],
      title: string,
      details: string,
      type?: ActivityLog['type'],
      relatedRecordId?: string,
      beforeValue?: string,
      afterValue?: string
    ) => {
      const role = data.currentRole || 'admin';
      const now = new Date().toISOString();
      const newActivity: ActivityLog = {
        id: generateEntityId('ACT'),
        timestamp: now,
        updatedAt: now,
        category,
        title,
        details,
        type,
        user: role === 'salesman' ? 'Salesman Terminal' : 'Administrator',
        userRole: role,
        relatedRecordId,
        beforeValue,
        afterValue,
      };

      setData(prev => ({
        ...prev,
        activities: [newActivity, ...(prev.activities || [])].slice(0, 500),
      }));

      saveActivityLogToFirestore(newActivity).catch(err => {
        console.warn('Activity log Firestore sync warning:', err);
      });
    },
    [data.currentRole]
  );

  // Modular Business Logic Hooks
  const {
    handleCompleteSale,
    handleDeleteSale,
    handleCancelSale,
    handleUpdateSale,
    handleReplaceEditedSale,
    handleOpenSalesReturn,
    handleSaveSalesReturn,
    receiptModalOpen,
    setReceiptModalOpen,
    activeReceiptSale,
    setActiveReceiptSale,
    saleToEdit,
    setSaleToEdit,
    salesReturnModalOpen,
    setSalesReturnModalOpen,
    salesReturnInitialSale,
    setSalesReturnInitialSale,
  } = useSales({ data, setData, logActivity, showToast });

  const {
    handleSaveStock,
    handleDeleteInventory,
    handlePermanentDeleteInventory,
    handleRestoreInventory,
    handleStockAdjustment,
    handleAddCategory,
    handleDeleteCategory,
    handleRenameCategory,
    handleAddProductFromPurchases,
    stockModalOpen,
    setStockModalOpen,
    editStockItem,
    setEditStockItem,
  } = useInventory({ data, setData, logActivity, showToast });

  const [usedMobilesModalOpen, setUsedMobilesModalOpen] = useState(false);
  const [stockInitialCategory, setStockInitialCategory] = useState<string | undefined>(undefined);

  const {
    handleSaveKhataCustomer,
    handleSettleKhataBalance,
    handleUpdateKhataBalance,
    handleEditKhataTransaction,
    handleDeleteKhataTransaction,
    handleDeleteKhataCustomer,
    addKhataModalOpen,
    setAddKhataModalOpen,
    settleKhataModalOpen,
    setSettleKhataModalOpen,
    settleCustomer,
    setSettleCustomer,
    selectedKhataCustomerId,
    setSelectedKhataCustomerId,
  } = useKhata({ data, setData, logActivity, showToast });

  const homeCashSummary = useCashDrawer(data);
  const homePendingKhataTotal = useMemo(
    () => (data.khata || []).reduce((sum, c) => sum + (c.balance > 0 ? c.balance : 0), 0),
    [data.khata]
  );

  // Safe Schema Migration and Firebase Synchronization on Mount (No Risky Data Wipe!)
  const isInitialSyncDoneRef = useRef(false);
  const skipImmediateLoginParityRef = useRef(false);

  const computeLocalBrandLogosHash = useCallback((settings?: ShopSettings): string => {
    if (!settings) return '';
    const entries: Array<[string, string]> = [];
    (['logo', 'shopLogo', 'invoiceLogo', 'loginPageLogo'] as const).forEach(k => {
      const v = settings[k];
      if (typeof v === 'string' && v.startsWith('data:') && v.length > 2048) {
        entries.push([k, v]);
      }
    });
    if (entries.length === 0) return '';
    entries.sort(([a], [b]) => a.localeCompare(b));
    return computeMediaHash(entries.map(([k, v]) => `${k}:${v}`).join('|'));
  }, []);

  const isHydratingMediaRef = useRef(false);

  const hydrateMissingMediaInBackground = useCallback(
    (snapshotData: AppData, storeId = DEFAULT_STORE_ID) => {
      if (isHydratingMediaRef.current) return;
      if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) return;

      isHydratingMediaRef.current = true;
      (async () => {
        try {
          const remoteBrandHash = snapshotData.settings?.brandLogosHash;
          if (remoteBrandHash && computeLocalBrandLogosHash(snapshotData.settings) !== remoteBrandHash) {
            const logos = await fetchBrandLogosIfMissing(storeId, remoteBrandHash).catch(() => null);
            if (logos) {
              setData(prev => ({
                ...prev,
                settings: {
                  ...prev.settings,
                  ...(logos.logo ? { logo: logos.logo } : {}),
                  ...(logos.shopLogo ? { shopLogo: logos.shopLogo } : {}),
                  ...(logos.invoiceLogo ? { invoiceLogo: logos.invoiceLogo } : {}),
                  ...(logos.loginPageLogo ? { loginPageLogo: logos.loginPageLogo } : {}),
                  ...(logos.brandLogosHash ? { brandLogosHash: logos.brandLogosHash } : {}),
                },
              }));
            }
          }

          type HydrationTask = {
            colKey: 'inventory' | 'khata' | 'expenses' | 'supplierPurchases';
            idKey: string;
            itemId: string;
            field: 'image' | 'purchasedCustomerImage' | 'invoiceImage';
            mediaId: string;
            expectedHash?: string;
          };
          const tasks: HydrationTask[] = [];

          (snapshotData.inventory || []).forEach(item => {
            if (
              item.imageMediaId &&
              (!item.image || (item.imageHash && computeMediaHash(item.image) !== item.imageHash))
            ) {
              tasks.push({
                colKey: 'inventory',
                idKey: 'id',
                itemId: item.id,
                field: 'image',
                mediaId: item.imageMediaId,
                expectedHash: item.imageHash,
              });
            }
            if (
              item.purchasedCustomerImageMediaId &&
              (!item.purchasedCustomerImage ||
                (item.purchasedCustomerImageHash &&
                  computeMediaHash(item.purchasedCustomerImage) !== item.purchasedCustomerImageHash))
            ) {
              tasks.push({
                colKey: 'inventory',
                idKey: 'id',
                itemId: item.id,
                field: 'purchasedCustomerImage',
                mediaId: item.purchasedCustomerImageMediaId,
                expectedHash: item.purchasedCustomerImageHash,
              });
            }
          });

          (snapshotData.khata || []).forEach(cust => {
            if (
              cust.imageMediaId &&
              (!cust.image || (cust.imageHash && computeMediaHash(cust.image) !== cust.imageHash))
            ) {
              tasks.push({
                colKey: 'khata',
                idKey: 'id',
                itemId: cust.id,
                field: 'image',
                mediaId: cust.imageMediaId,
                expectedHash: cust.imageHash,
              });
            }
          });

          (snapshotData.expenses || []).forEach(exp => {
            if (
              exp.imageMediaId &&
              (!exp.image || (exp.imageHash && computeMediaHash(exp.image) !== exp.imageHash))
            ) {
              tasks.push({
                colKey: 'expenses',
                idKey: 'id',
                itemId: exp.id,
                field: 'image',
                mediaId: exp.imageMediaId,
                expectedHash: exp.imageHash,
              });
            }
          });

          (snapshotData.supplierPurchases || []).forEach(pur => {
            const pid = pur.id || pur.billNo;
            if (
              pid &&
              pur.invoiceImageMediaId &&
              (!pur.invoiceImage ||
                (pur.invoiceImageHash && computeMediaHash(pur.invoiceImage) !== pur.invoiceImageHash))
            ) {
              tasks.push({
                colKey: 'supplierPurchases',
                idKey: 'id',
                itemId: pid,
                field: 'invoiceImage',
                mediaId: pur.invoiceImageMediaId,
                expectedHash: pur.invoiceImageHash,
              });
            }
          });

          const startReadUnits = getDailyCloudUsage().readsToday;
          for (const task of tasks) {
            if (getQuotaExceededFlag() || (typeof navigator !== 'undefined' && !navigator.onLine)) break;
            // Cap live server media reads per pass to avoid quota spikes on login/refresh (IDB cache hits cost 0 units)
            if (getDailyCloudUsage().readsToday - startReadUnits >= 60) break;

            const dataUrl = await fetchMediaDocIfMissing(storeId, task.mediaId, task.expectedHash).catch(() => null);
            if (!dataUrl) continue;
            setData(prev => {
              const arr = (prev as any)[task.colKey];
              if (!Array.isArray(arr)) return prev;
              let touched = false;
              const nextArr = arr.map((row: any) => {
                const rowId = row?.[task.idKey] || (task.colKey === 'supplierPurchases' ? row?.billNo : undefined);
                if (rowId === task.itemId && row?.[task.field] !== dataUrl) {
                  touched = true;
                  return { ...row, [task.field]: dataUrl };
                }
                return row;
              });
              return touched ? { ...prev, [task.colKey]: nextArr } : prev;
            });
          }
        } finally {
          isHydratingMediaRef.current = false;
        }
      })();
    },
    [computeLocalBrandLogosHash]
  );

  useEffect(() => {
    let cancelled = false;
    // Check if an active authenticated user session exists (e.g., across refreshes)
    const sessionUser = getSavedSessionUser();
    setActiveStoreId(DEFAULT_STORE_ID);

    (async () => {
      const migration = await runStructuralIdbMigration(DEFAULT_STORE_ID, {
        authenticatedUser: sessionUser || undefined,
      }).catch(() => null);
      if (cancelled) return;

      await migrateAndInitializeData(
        updatedData => {
          if (cancelled) return;
          const canonicalized = canonicalizeUsedCategoriesData(updatedData);
          const cleanData = canonicalized.changed ? canonicalized.nextData : updatedData;
          setData(prev => {
            const activeSessionUser = getSavedSessionUser();
            if (!activeSessionUser) {
              return {
                ...cleanData,
                currentUser: undefined,
                currentRole: 'admin',
              };
            }
            const activeUser =
              prev.currentUser && prev.currentUser.id === activeSessionUser.id
                ? prev.currentUser
                : activeSessionUser;
            return {
              ...cleanData,
              currentUser: activeUser,
              currentRole: activeUser.role || 'admin',
            };
          });
          isInitialSyncDoneRef.current = true;
          pruneAndDeduplicatePendingWrites(cleanData).catch(() => {});
          if (sessionUser) {
            hydrateMissingMediaInBackground(cleanData, DEFAULT_STORE_ID);
          }
        },
        DEFAULT_STORE_ID,
        {
          preMigratedData: migration?.mergedLocalData,
          skipCloudIfUnauthenticated: !sessionUser,
          skipCloudIfBaselineExists: true,
          skipSubcollectionsIfRecentMs: 10 * 60 * 1000,
        }
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [hydrateMissingMediaInBackground]);

  // Safeguard: Ensure active role is never on restricted tabs & desktop never stays on mobile 'home'
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024 && activeTab === 'home') {
      setActiveTab(getFirstAllowedDesktopTab(effectivePermissions));
      return;
    }
    if (!isTabAllowed(activeTab, effectivePermissions)) {
      setActiveTab(
        typeof window !== 'undefined' && window.innerWidth < 1024
          ? 'home'
          : getFirstAllowedDesktopTab(effectivePermissions)
      );
    }
  }, [effectivePermissions, activeTab]);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 1024 && activeTab === 'home') {
        setActiveTab(getFirstAllowedDesktopTab(effectivePermissions));
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [activeTab, effectivePermissions]);

  // Navigation History Stack & Android/Browser Hardware Back Button Interception
  const tabHistoryRef = useRef<string[]>([]);
  const lastBackExitAttemptRef = useRef<number>(0);
  const allowNativeExitRef = useRef<boolean>(false);

  const getRootTab = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) return 'home';
    const perms = getEffectiveRolePermissions(
      dataRef.current.currentRole || 'admin',
      dataRef.current.settings?.salesmanPermissions
    );
    return getFirstAllowedDesktopTab(perms);
  }, []);

  const handleSelectTab = useCallback((nextTab: string) => {
    setActiveTab(prev => {
      if (prev === nextTab) return prev;
      const rootTab = getRootTab();
      if (nextTab === rootTab) {
        tabHistoryRef.current = [];
      } else {
        const filtered = tabHistoryRef.current.filter(t => t !== nextTab);
        tabHistoryRef.current = [...filtered.slice(-24), prev];
      }
      lastBackExitAttemptRef.current = 0;
      return nextTab;
    });
  }, [getRootTab]);

  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (mainScrollRef.current && mainScrollRef.current.scrollTop !== 0) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  const navGuardRef = useRef({
    activeTab,
    isMenuOpen,
    pdfModalOpen,
    tabSettingsModalOpen,
    expenseCategoryModalOpen,
    expenseModalOpen,
    salesReturnModalOpen,
    settleKhataModalOpen,
    addKhataModalOpen,
    stockModalOpen,
    usedMobilesModalOpen,
    receiptModalOpen,
    currentRole: data.currentRole || 'admin',
    effectivePermissions,
  });
  navGuardRef.current = {
    activeTab,
    isMenuOpen,
    pdfModalOpen,
    tabSettingsModalOpen,
    expenseCategoryModalOpen,
    expenseModalOpen,
    salesReturnModalOpen,
    settleKhataModalOpen,
    addKhataModalOpen,
    stockModalOpen,
    usedMobilesModalOpen,
    receiptModalOpen,
    currentRole: data.currentRole || 'admin',
    effectivePermissions,
  };

  const isAuthenticated = Boolean(data.currentUser);
  const currentUserId = data.currentUser?.id;
  const currentUserRole = data.currentUser?.role;

  // One-time background migration to move existing inline base64 photos into stores/{storeId}/media/*
  // so live listeners and root docs stay tiny (<1 KB/doc) without losing any photo.
  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = setTimeout(() => {
      offloadExistingInlinePhotosOnce(dataRef.current, DEFAULT_STORE_ID).catch(() => {});
    }, 4000);
    return () => clearTimeout(timer);
  }, [isAuthenticated]);

  // Automatic, idempotent reconciliation: ensures any active Stock Inward items/IMEIs missing
  // from Inventory (or trapped in ARCHIVED items) are automatically restored to Inventory.
  const isReconcilingPurchasesRef = useRef(false);
  useEffect(() => {
    if (!isAuthenticated || !isInitialSyncDoneRef.current) return;
    const timer = window.setTimeout(() => {
      if (!isInitialSyncDoneRef.current || isReconcilingPurchasesRef.current) return;
      isReconcilingPurchasesRef.current = true;
      try {
        const activeSid = DEFAULT_STORE_ID;
        const recon = reconcileMissingPurchasesToInventory(dataRef.current, activeSid);
        if (recon.changed) {
          setData(prev => ({
            ...prev,
            lastModified: recon.nextData.lastModified,
            inventory: recon.nextData.inventory,
            imeiRecords: recon.nextData.imeiRecords,
            deletedIds: recon.nextData.deletedIds,
            deletedInventoryIds: recon.nextData.deletedInventoryIds,
          }));
          recon.changedItems.forEach(item => {
            saveInventoryItemToFirestore(item, activeSid).catch(() => {});
          });
          if (recon.changedImeis.length > 0) {
            saveImeiRecordsBatchToFirestore(recon.changedImeis, activeSid).catch(() => {});
          }
          if (recon.tombstonesChanged) {
            saveRootConfigToFirestore({
              deletedIds: recon.nextData.deletedIds,
              deletedInventoryIds: recon.nextData.deletedInventoryIds,
            }, activeSid).catch(() => {});
          }
          if (
            recon.recoveredUnits > 0 ||
            recon.activatedCount > 0 ||
            recon.cleanedSoldUnits > 0 ||
            recon.healedPriceCount > 0
          ) {
            const parts: string[] = [];
            if (recon.recoveredUnits > 0) parts.push(`${recon.recoveredUnits} unit(s) synced`);
            if (recon.activatedCount > 0) parts.push(`${recon.activatedCount} archived product(s) restored`);
            if (recon.cleanedSoldUnits > 0) parts.push(`${recon.cleanedSoldUnits} sold item(s) removed from inventory`);
            if (recon.healedPriceCount > 0) parts.push(`${recon.healedPriceCount} price(s) synced`);
            showToast(`Inventory sync: ${parts.join(', ')}!`, 'success');
          }
        }
      } finally {
        isReconcilingPurchasesRef.current = false;
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [isAuthenticated, data.supplierPurchases, data.inventory, data.sales, data.salesReturns, showToast]);

  // Quota-safe bi-directional Cloud parity check (10 count reads normally; one-time V2 full verification)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (skipImmediateLoginParityRef.current) {
      skipImmediateLoginParityRef.current = false;
      return;
    }
    let cancelled = false;
    const activeSid = DEFAULT_STORE_ID;
    const timer = window.setTimeout(() => {
      if (cancelled || !isInitialSyncDoneRef.current) return;
      reconcileStoreWithCloudParity(dataRef.current, activeSid)
        .then(res => {
          if (cancelled || !res.changed) return;
          const canonRes = canonicalizeUsedCategoriesData(res.data);
          const cleanResData = canonRes.changed ? canonRes.nextData : res.data;
          setData(prev => {
            const merged = mergeAppData(prev, cleanResData);
            return {
              ...merged,
              currentUser: prev.currentUser,
              currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
            };
          });
          if (res.downloadedCount > 0) {
            hydrateMissingMediaInBackground(cleanResData, activeSid);
          }
          if (res.uploadedCount > 0 || res.downloadedCount > 0) {
            const parts: string[] = [];
            if (res.uploadedCount > 0) parts.push(`${res.uploadedCount} uploaded`);
            if (res.downloadedCount > 0) parts.push(`${res.downloadedCount} synced`);
            showToast(`Cloud parity sync: ${parts.join(', ')}`, 'success');
          }
        })
        .catch(() => {});
    }, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAuthenticated, hydrateMissingMediaInBackground, showToast]);

  // Role-based session timeout enforcement: Admin = 6 hours, Salesman = 1 day (24 hours)
  useEffect(() => {
    if (!currentUserId) return;

    let handledExpiry = false;
    const expireSessionNow = (showNotice: boolean = true) => {
      if (handledExpiry) return;
      handledExpiry = true;
      clearCurrentSession();
      setIsMenuOpen(false);
      setData(prev => {
        if (!prev.currentUser) return prev;
        return {
          ...prev,
          currentUser: undefined,
          currentRole: 'admin',
        };
      });
      if (showNotice) {
        const limitLabel = currentUserRole === 'salesman' ? '1 day (24h)' : '6 hours';
        const roleLabel = currentUserRole === 'salesman' ? 'Salesman' : 'Admin';
        showToast(`${roleLabel} session expired (${limitLabel} limit). Please sign in again.`, 'warning');
      }
    };

    const checkSessionValidity = () => {
      const validUser = getSavedSessionUser();
      const expiresAt = getSessionExpirationTimestamp();
      if (!validUser || !expiresAt || Date.now() >= expiresAt) {
        expireSessionNow(true);
        return false;
      }
      return true;
    };

    if (!checkSessionValidity()) return;

    const expiresAt = getSessionExpirationTimestamp();
    const remainingMs = expiresAt ? Math.max(1000, expiresAt - Date.now()) : 60 * 1000;
    const exactTimerId = window.setTimeout(() => {
      checkSessionValidity();
    }, Math.min(remainingMs, 24 * 60 * 60 * 1000 + 1000));

    const pollIntervalId = window.setInterval(() => {
      checkSessionValidity();
    }, 15 * 1000);

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      checkSessionValidity();
    };

    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === SESSION_STORAGE_KEY && !e.newValue) {
        checkSessionValidity();
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('storage', handleStorageSync);

    return () => {
      window.clearTimeout(exactTimerId);
      window.clearInterval(pollIntervalId);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [currentUserId, currentUserRole, showToast]);

  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined') return;

    allowNativeExitRef.current = false;
    let sentinelTimerId: number | null = null;
    try {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
      const currentState = window.history.state;
      if (!currentState?.posGuard && !currentState?.posGuardRoot) {
        window.history.replaceState({ posGuardRoot: true }, '');
        window.history.pushState({ posGuard: true }, '');
      } else if (currentState?.posGuardRoot) {
        window.history.pushState({ posGuard: true }, '');
      }
    } catch {
      // Ignore restricted history API contexts
    }

    const pushGuardSentinel = () => {
      if (sentinelTimerId !== null) {
        window.clearTimeout(sentinelTimerId);
      }
      sentinelTimerId = window.setTimeout(() => {
        sentinelTimerId = null;
        if (allowNativeExitRef.current) return;
        try {
          if (!window.history.state?.posGuard) {
            window.history.pushState({ posGuard: true }, '');
          }
        } catch {
          // Ignore
        }
      }, 80);
    };

    const handlePopState = () => {
      if (allowNativeExitRef.current) {
        return;
      }

      // 1. Let active modals / child overlays intercept and close first
      const backEvent = new CustomEvent('pos-hardware-back', { cancelable: true });
      window.dispatchEvent(backEvent);
      if (backEvent.defaultPrevented) {
        lastBackExitAttemptRef.current = 0;
        pushGuardSentinel();
        return;
      }

      // 2. Close App-owned modals/drawers in strict top-down z-order
      const s = navGuardRef.current;
      if (s.pdfModalOpen) {
        setPdfModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.tabSettingsModalOpen) {
        setTabSettingsModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.expenseCategoryModalOpen) {
        setExpenseCategoryModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.expenseModalOpen) {
        setExpenseModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.salesReturnModalOpen) {
        setSalesReturnModalOpen(false);
        setSalesReturnInitialSale(null);
        pushGuardSentinel();
        return;
      }
      if (s.settleKhataModalOpen) {
        setSettleKhataModalOpen(false);
        setSettleCustomer(null);
        pushGuardSentinel();
        return;
      }
      if (s.addKhataModalOpen) {
        setAddKhataModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.stockModalOpen) {
        setStockModalOpen(false);
        setStockInitialCategory(undefined);
        pushGuardSentinel();
        return;
      }
      if (s.usedMobilesModalOpen) {
        setUsedMobilesModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (s.receiptModalOpen) {
        setReceiptModalOpen(false);
        pushGuardSentinel();
        return;
      }
      if (window.innerWidth < 1024 && s.isMenuOpen) {
        setIsMenuOpen(false);
        pushGuardSentinel();
        return;
      }

      // 3. Navigate back across tab history or return to Home / Dashboard
      const rootTab = getRootTab();
      while (tabHistoryRef.current.length > 0) {
        const prevTab = tabHistoryRef.current.pop()!;
        if (
          prevTab &&
          prevTab !== s.activeTab &&
          isTabAllowed(prevTab, s.effectivePermissions) &&
          (window.innerWidth < 1024 || prevTab !== 'home')
        ) {
          setActiveTab(prevTab);
          lastBackExitAttemptRef.current = 0;
          pushGuardSentinel();
          return;
        }
      }

      if (s.activeTab !== rootTab) {
        setActiveTab(rootTab);
        lastBackExitAttemptRef.current = 0;
        pushGuardSentinel();
        return;
      }

      // 4. At root tab with nothing open: double-back within 2s to exit cleanly
      const now = Date.now();
      if (now - lastBackExitAttemptRef.current < 2000) {
        allowNativeExitRef.current = true;
        try {
          window.history.back();
        } catch {
          // Allow natural browser close
        }
        return;
      }

      lastBackExitAttemptRef.current = now;
      showToast('Press back again to exit app', 'info');
      pushGuardSentinel();
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      if (sentinelTimerId !== null) {
        window.clearTimeout(sentinelTimerId);
      }
      window.removeEventListener('popstate', handlePopState);
    };
  }, [
    isAuthenticated,
    getRootTab,
    showToast,
    setSalesReturnModalOpen,
    setSalesReturnInitialSale,
    setSettleKhataModalOpen,
    setSettleCustomer,
    setAddKhataModalOpen,
    setStockModalOpen,
    setReceiptModalOpen,
  ]);

  // Hourly Repairable Mobile Reminder ("Please repair this mobile and sell")
  useEffect(() => {
    if (!isAuthenticated) return;
    const REPAIRABLE_LAST_KEY = 'mobile_pos_repairable_last_notified_at';
    const ONE_HOUR_MS = 60 * 60 * 1000;

    const getRepairableNames = (): string[] => {
      return (dataRef.current.inventory || [])
        .filter(item => {
          if (!item || item.status === 'ARCHIVED' || (Number(item.qty) || 0) <= 0) return false;
          const cond = (item.condition || '').trim().toLowerCase();
          const note = (item.note || '').toLowerCase();
          const varHasRepairable = (item.variants || []).some(
            v =>
              (v.condition || '').trim().toLowerCase() === 'repairable' ||
              (v.note || '').toLowerCase().includes('repairable')
          );
          return cond === 'repairable' || note.includes('repairable') || varHasRepairable;
        })
        .map(item => item.name);
    };

    const checkAndNotifyRepairable = () => {
      const repairableNames = getRepairableNames();
      if (repairableNames.length === 0) return;

      let lastAt = 0;
      try {
        lastAt = Number(localStorage.getItem(REPAIRABLE_LAST_KEY) || '0') || 0;
      } catch {
        lastAt = 0;
      }

      const now = Date.now();
      if (lastAt === 0) {
        // Initialize timer anchor when first Repairable device is detected
        try {
          localStorage.setItem(REPAIRABLE_LAST_KEY, String(now));
        } catch {
          // ignore
        }
        return;
      }

      if (now - lastAt >= ONE_HOUR_MS) {
        try {
          localStorage.setItem(REPAIRABLE_LAST_KEY, String(now));
        } catch {
          // ignore
        }
        const previewList =
          repairableNames.length <= 2
            ? repairableNames.join(', ')
            : `${repairableNames.slice(0, 2).join(', ')} (+${repairableNames.length - 2} more)`;
        const msg = `Please repair this mobile and sell: ${previewList}`;
        showToast(msg, 'warning');
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('Repairable Mobile Reminder', { body: msg });
          } catch {
            // ignore
          }
        }
      }
    };

    checkAndNotifyRepairable();
    const intervalId = window.setInterval(checkAndNotifyRepairable, 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [isAuthenticated, data.inventory, showToast]);

  // Apply visual theme to document root & keep system status bar theme-color synced
  useEffect(() => {
    const activeTheme = data.settings?.theme || 'blue-white';
    document.documentElement.setAttribute('data-theme', activeTheme);
    if (activeTheme === 'dark' || activeTheme === 'gold-black') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const color =
        activeTheme === 'dark'
          ? '#000000'
          : activeTheme === 'gold-black'
          ? '#09090c'
          : '#ffffff';
      metaTheme.setAttribute('content', color);
    }
  }, [data.settings?.theme]);

  // iOS-only: prevent initial-load viewport scroll drift & keep root anchored edge-to-edge without rotation
  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!isIOS) return;

    document.documentElement.classList.add('ios-device');

    const syncStandaloneClass = () => {
      const isStandalone =
        Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone) ||
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches;
      document.documentElement.classList.toggle('ios-standalone', isStandalone);
    };

    let lastHeight = Math.round(window.innerHeight || 0);
    let rafViewportId: number | null = null;

    const applyIOSViewport = () => {
      rafViewportId = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncStandaloneClass();
      const active = document.activeElement as HTMLElement | null;
      const isTyping =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable);

      const nextH = Math.round(window.innerHeight || 0);
      if (!isTyping && nextH > 0 && Math.abs(nextH - lastHeight) >= 60) {
        lastHeight = nextH;
        document.documentElement.style.setProperty('--ios-app-height', `${nextH}px`);
      }

      if (!isTyping && (window.scrollY > 2 || window.scrollX > 2)) {
        window.scrollTo(0, 0);
      }
    };

    const syncIOSViewport = () => {
      if (rafViewportId !== null) return;
      rafViewportId = window.requestAnimationFrame(applyIOSViewport);
    };

    const handleFocusOut = () => {
      window.setTimeout(syncIOSViewport, 80);
    };

    syncStandaloneClass();
    if (lastHeight > 0) {
      document.documentElement.style.setProperty('--ios-app-height', `${lastHeight}px`);
    }
    const t1 = window.setTimeout(syncIOSViewport, 60);
    const t2 = window.setTimeout(syncIOSViewport, 300);

    const vv = window.visualViewport;
    window.addEventListener('resize', syncIOSViewport, { passive: true });
    vv?.addEventListener('resize', syncIOSViewport);
    window.addEventListener('orientationchange', syncIOSViewport, { passive: true });
    window.addEventListener('focusout', handleFocusOut, { passive: true });

    return () => {
      if (rafViewportId !== null) {
        window.cancelAnimationFrame(rafViewportId);
      }
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', syncIOSViewport);
      vv?.removeEventListener('resize', syncIOSViewport);
      window.removeEventListener('orientationchange', syncIOSViewport);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  // Sync to local storage mirror on state updates (debounced so rapid state updates stay instant & 60fps)
  const pendingLocalSaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const canPersist =
      isInitialSyncDoneRef.current || (data.users && data.users.length > 0) || data.inventory.length > 0;
    if (!canPersist) return;

    if (pendingLocalSaveRef.current) {
      clearTimeout(pendingLocalSaveRef.current);
    }
    pendingLocalSaveRef.current = setTimeout(() => {
      pendingLocalSaveRef.current = null;
      saveStoredData(dataRef.current, DEFAULT_STORE_ID);
    }, 320);

    return () => {
      if (pendingLocalSaveRef.current) {
        clearTimeout(pendingLocalSaveRef.current);
      }
    };
  }, [data]);

  useEffect(() => {
    let resumeFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushPendingSave = () => {
      if (pendingLocalSaveRef.current) {
        clearTimeout(pendingLocalSaveRef.current);
        pendingLocalSaveRef.current = null;
        saveStoredData(dataRef.current, DEFAULT_STORE_ID);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (resumeFlushTimer) {
          clearTimeout(resumeFlushTimer);
          resumeFlushTimer = null;
        }
        flushPendingSave();
      } else if (document.visibilityState === 'visible') {
        if (resumeFlushTimer) clearTimeout(resumeFlushTimer);
        resumeFlushTimer = setTimeout(() => {
          resumeFlushTimer = null;
          processPendingWritesQueue().catch(() => {});
        }, 450);
      }
    };
    window.addEventListener('beforeunload', flushPendingSave);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (resumeFlushTimer) clearTimeout(resumeFlushTimer);
      window.removeEventListener('beforeunload', flushPendingSave);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [hydrateMissingMediaInBackground]);

  // Live Real-Time Multi-Device Firestore Synchronization (Incremental Deltas + Root Config + Tombstones)
  useEffect(() => {
    if (!isAuthenticated) return;
    const activeSid = DEFAULT_STORE_ID;

    const parseMs = (val?: string): number => {
      if (!val) return 0;
      const t = Date.parse(val);
      return Number.isFinite(t) ? t : 0;
    };

    const getCollectionMeta = (
      colKey: SyncCollectionKey
    ): {
      prefix: string;
      getId: (x: any) => string | undefined;
      getTime: (x: any) => string | undefined;
      sortDescBy?: (x: any) => string | undefined;
      limitCount?: number;
    } => {
      switch (colKey) {
        case 'inventory':
          return { prefix: 'STK', getId: x => x.id, getTime: x => x.updatedAt || x.createdAt };
        case 'sales':
          return { prefix: 'INV', getId: x => x.invNo, getTime: x => x.updatedAt || x.date, sortDescBy: x => x.date };
        case 'khata':
          return { prefix: 'KHT', getId: x => x.id, getTime: x => x.updatedAt || x.lastUpdated };
        case 'expenses':
          return { prefix: 'EXP', getId: x => x.id, getTime: x => x.updatedAt || x.date, sortDescBy: x => x.date };
        case 'supplierPurchases':
          return {
            prefix: 'PUR',
            getId: x => x.id || x.billNo,
            getTime: x => x.updatedAt || x.reversedAt || x.date,
            sortDescBy: x => x.date,
          };
        case 'dailyClosings':
          return {
            prefix: 'DCL',
            getId: x => x.id || x.date,
            getTime: x => x.updatedAt || x.createdAt || x.date,
            sortDescBy: x => x.date,
          };
        case 'salesReturns':
          return {
            prefix: 'RET',
            getId: x => x.returnNo || x.id,
            getTime: x => x.updatedAt || x.returnDate,
            sortDescBy: x => x.returnDate,
          };
        case 'stockAdjustments':
          return {
            prefix: 'ADJ',
            getId: x => x.id,
            getTime: x => x.updatedAt || x.adjustedAt,
            sortDescBy: x => x.adjustedAt,
          };
        case 'purchasesLedger':
          return {
            prefix: 'PL',
            getId: x => x.id,
            getTime: x => x.updatedAt || x.date,
            sortDescBy: x => x.date,
          };
        case 'imeiRecords':
          return { prefix: 'IMEI', getId: x => x.id || x.imei, getTime: x => x.updatedAt || x.createdAt };
        case 'activities':
          return {
            prefix: 'ACT',
            getId: x => x.id,
            getTime: x => x.updatedAt || x.timestamp,
            sortDescBy: x => x.timestamp,
            limitCount: 500,
          };
      }
    };

    const unsubscribe = subscribeToStoreFullData(activeSid, {
      onRootConfig: (incomingPatch) => {
        const incomingBrandHash = incomingPatch.settings?.brandLogosHash;
        if (
          incomingBrandHash &&
          computeLocalBrandLogosHash(dataRef.current.settings) !== incomingBrandHash
        ) {
          fetchBrandLogosIfMissing(activeSid)
            .then(logos => {
              if (!logos) return;
              setData(prev => ({
                ...prev,
                settings: {
                  ...prev.settings,
                  ...(logos.logo ? { logo: logos.logo } : {}),
                  ...(logos.shopLogo ? { shopLogo: logos.shopLogo } : {}),
                  ...(logos.invoiceLogo ? { invoiceLogo: logos.invoiceLogo } : {}),
                  ...(logos.loginPageLogo ? { loginPageLogo: logos.loginPageLogo } : {}),
                  ...(logos.brandLogosHash ? { brandLogosHash: logos.brandLogosHash } : {}),
                },
              }));
            })
            .catch(() => {});
        }
        setData(prev => {
          const merged = mergeAppData(prev, incomingPatch);
          return {
            ...merged,
            currentUser: prev.currentUser,
            currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
          };
        });
      },
      onCollectionDelta: (delta: CollectionDeltaEvent) => {
        const mediaChecks: Array<{
          colKey: 'inventory' | 'khata' | 'expenses' | 'supplierPurchases';
          idKey: string;
          itemId: string;
          field: 'image' | 'purchasedCustomerImage' | 'invoiceImage';
          mediaId: string;
          expectedHash?: string;
        }> = [];
        if (
          delta.collection === 'inventory' ||
          delta.collection === 'khata' ||
          delta.collection === 'expenses' ||
          delta.collection === 'supplierPurchases'
        ) {
          const idKey = delta.collection === 'supplierPurchases' ? 'id' : 'id';
          const currentList = ((dataRef.current as any)[delta.collection] || []) as any[];
          for (const { docId, item } of delta.upserts) {
            const rawId =
              (item as any).id ||
              (delta.collection === 'supplierPurchases' ? (item as any).billNo : undefined) ||
              docId;
            const localMatch = currentList.find(
              row => row?.id === rawId || (delta.collection === 'supplierPurchases' && row?.billNo === rawId)
            );
            const checkField = (
              field: 'image' | 'purchasedCustomerImage' | 'invoiceImage',
              mediaIdField: string,
              hashField: string
            ) => {
              const mId = (item as any)[mediaIdField] as string | undefined;
              const mHash = (item as any)[hashField] as string | undefined;
              if (!mId) return;
              const resolvedImg = ((item as any)[field] as string | undefined) || localMatch?.[field];
              if (!resolvedImg || (mHash && computeMediaHash(resolvedImg) !== mHash)) {
                mediaChecks.push({
                  colKey: delta.collection as any,
                  idKey,
                  itemId: rawId,
                  field,
                  mediaId: mId,
                  expectedHash: mHash,
                });
              }
            };
            if (delta.collection === 'inventory') {
              checkField('image', 'imageMediaId', 'imageHash');
              checkField('purchasedCustomerImage', 'purchasedCustomerImageMediaId', 'purchasedCustomerImageHash');
            } else if (delta.collection === 'khata' || delta.collection === 'expenses') {
              checkField('image', 'imageMediaId', 'imageHash');
            } else if (delta.collection === 'supplierPurchases') {
              checkField('invoiceImage', 'invoiceImageMediaId', 'invoiceImageHash');
            }
          }
        }

        setData(prev => {
          const { collection: colKey, upserts, removals } = delta;
          const meta = getCollectionMeta(colKey);
          const tombstones = prev.deletedIds?.[colKey] || [];
          const currentArr = Array.isArray((prev as any)[colKey]) ? ([...(prev as any)[colKey]] as any[]) : [];
          let changed = false;

          // Build lookup maps by exact ID and sanitized Firestore docId
          const indexById = new Map<string, number>();
          currentArr.forEach((item, idx) => {
            const rawId = meta.getId(item);
            if (rawId) {
              indexById.set(rawId, idx);
              indexById.set(toValidFirestoreDocId(rawId, meta.prefix), idx);
            }
          });

          const removalSet = new Set(removals);
          let nextArr = currentArr;

          if (removalSet.size > 0) {
            const filtered = nextArr.filter(item => {
              const rawId = meta.getId(item);
              if (!rawId) return true;
              const safeId = toValidFirestoreDocId(rawId, meta.prefix);
              if (removalSet.has(rawId) || removalSet.has(safeId)) {
                if (hasPendingWriteForCollectionDoc(colKey, rawId)) {
                  return true;
                }
                changed = true;
                return false;
              }
              return true;
            });
            nextArr = filtered;
            // Rebuild lookup indices after removals
            indexById.clear();
            nextArr.forEach((item, idx) => {
              const rawId = meta.getId(item);
              if (rawId) {
                indexById.set(rawId, idx);
                indexById.set(toValidFirestoreDocId(rawId, meta.prefix), idx);
              }
            });
          }

          for (const { docId, item } of upserts) {
            const itemId = meta.getId(item) || docId;
            const itemTimeStr = meta.getTime(item);

            if (isItemTombstoned(itemId, itemTimeStr, tombstones)) {
              continue;
            }

            const existingIdx = indexById.get(itemId) ?? indexById.get(docId);
            if (existingIdx !== undefined) {
              const existingItem = nextArr[existingIdx];
              const localMs = parseMs(meta.getTime(existingItem));
              const remoteMs = parseMs(itemTimeStr);

              let mergedItem: any;
              if (colKey === 'khata') {
                // Merge Khata transactions and tombstones across devices even if local has a newer timestamp
                mergedItem = mergeKhataCustomerRecords(
                  existingItem as KhataCustomer,
                  item as unknown as KhataCustomer,
                  true
                );
              } else {
                // Keep local item if it has a strictly newer timestamp
                if (localMs > remoteMs) {
                  continue;
                }

                mergedItem = { ...existingItem, ...item };
                if (colKey === 'inventory') {
                  mergedItem.image = (item as any).image || existingItem.image;
                  mergedItem.purchasedCustomerImage =
                    (item as any).purchasedCustomerImage || existingItem.purchasedCustomerImage;
                } else if (colKey === 'expenses') {
                  mergedItem.image = (item as any).image || existingItem.image;
                } else if (colKey === 'supplierPurchases') {
                  mergedItem.invoiceImage = (item as any).invoiceImage || existingItem.invoiceImage;
                }
              }

              if (JSON.stringify(existingItem) !== JSON.stringify(mergedItem)) {
                nextArr[existingIdx] = mergedItem;
                changed = true;
              }
            } else {
              nextArr.push(item);
              const newIdx = nextArr.length - 1;
              indexById.set(itemId, newIdx);
              indexById.set(docId, newIdx);
              changed = true;
            }
          }

          if (!changed) return prev;

          if (meta.sortDescBy) {
            nextArr.sort((a, b) => parseMs(meta.sortDescBy!(b)) - parseMs(meta.sortDescBy!(a)));
          }
          if (meta.limitCount && nextArr.length > meta.limitCount) {
            nextArr = nextArr.slice(0, meta.limitCount);
          }

          return {
            ...prev,
            [colKey]: nextArr,
          };
        });

        for (const mc of mediaChecks) {
          fetchMediaDocIfMissing(activeSid, mc.mediaId, mc.expectedHash)
            .then(dataUrl => {
              if (!dataUrl) return;
              setData(prev => {
                const arr = (prev as any)[mc.colKey];
                if (!Array.isArray(arr)) return prev;
                let touched = false;
                const nextArr = arr.map((row: any) => {
                  const rowId =
                    row?.[mc.idKey] || (mc.colKey === 'supplierPurchases' ? row?.billNo : undefined);
                  if (rowId === mc.itemId && row?.[mc.field] !== dataUrl) {
                    touched = true;
                    return { ...row, [mc.field]: dataUrl };
                  }
                  return row;
                });
                return touched ? { ...prev, [mc.colKey]: nextArr } : prev;
              });
            })
            .catch(() => {});
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [isAuthenticated, computeLocalBrandLogosHash]);

  // Mobile keyboard scroll into view handler
  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      if (window.matchMedia('(max-width: 1023px)').matches) {
        const target = e.target as HTMLElement;
        if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) {
          setTimeout(() => {
            target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }, 300);
        }
      }
    };
    document.addEventListener('focusin', handleFocusIn);
    return () => document.removeEventListener('focusin', handleFocusIn);
  }, []);

  const handleOpenPdfReport = (
    tab: 'sales' | 'inventory' | 'khata' | 'expenses' | 'activity' | 'dailyClosing' | 'purchases',
    initialCat?: string
  ) => {
    setPdfModalTab(tab);
    setPdfModalCategory(initialCat || 'all');
    setPdfModalOpen(true);
  };

  // Manual Force Refresh & Multi-Device Sync Handler
  const handleManualSyncData = useCallback(async () => {
    const activeSid = DEFAULT_STORE_ID;
    try {
      showToast('Syncing pending writes & checking cloud parity...', 'info');
      const flushRes = await processPendingWritesQueue({ manualRetry: true });
      if (getQuotaExceededFlag()) {
        showToast('Cloud sync paused due to Firebase quota limit — local data is safe.', 'warning');
        return;
      }
      if (flushRes.failed > 0) {
        showToast(
          `Queued writes updated (${flushRes.processed} synced, ${flushRes.failed} still waiting).`,
          'warning'
        );
        return;
      }
      const parityRes = await reconcileStoreWithCloudParity(dataRef.current, activeSid, { force: true });
      let latestState = dataRef.current;
      if (parityRes.changed) {
        latestState = parityRes.data;
        setData(prev => ({
          ...parityRes.data,
          currentUser: prev.currentUser,
          currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
        }));
        hydrateMissingMediaInBackground(parityRes.data, activeSid);
      }
      const lightCatchUp12hIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
      await migrateAndInitializeData(
        (reloadedData) => {
          setData(prev => ({
            ...reloadedData,
            currentUser: prev.currentUser,
            currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
          }));
          hydrateMissingMediaInBackground(reloadedData, activeSid);
        },
        activeSid,
        {
          currentState: latestState,
          forceServer: false,
          forceFullSync: false,
          lightCatchUpSinceIso: lightCatchUp12hIso,
        }
      );
      if (parityRes.uploadedCount > 0 || parityRes.downloadedCount > 0) {
        showToast(
          `Synced (${parityRes.uploadedCount} uploaded, ${parityRes.downloadedCount} downloaded)!`,
          'success'
        );
      } else {
        showToast('Latest data synchronized cleanly!', 'success');
      }
    } catch (err) {
      console.warn('Manual sync warning:', err);
      showToast('Data sync complete with offline cache', 'info');
    }
  }, [showToast, hydrateMissingMediaInBackground]);

  // Manual Deep Recovery Handler for Stock Inward / Purchases (Respects Tombstones)
  const handleRecoverMissingPurchases = useCallback(async (): Promise<number> => {
    const activeSid = DEFAULT_STORE_ID;
    try {
      const { mergedData, recoveredPurchasesCount } = await recoverAllMissingStoreData(dataRef.current, activeSid);
      const recon = reconcileMissingPurchasesToInventory(mergedData, activeSid);
      const finalData = recon.changed ? recon.nextData : mergedData;
      setData(prev => ({
        ...finalData,
        currentUser: prev.currentUser,
        currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
      }));
      if (recon.changed) {
        recon.changedItems.forEach(item => {
          saveInventoryItemToFirestore(item, activeSid).catch(() => {});
        });
        if (recon.changedImeis.length > 0) {
          saveImeiRecordsBatchToFirestore(recon.changedImeis, activeSid).catch(() => {});
        }
        if (recon.tombstonesChanged) {
          saveRootConfigToFirestore({
            deletedIds: finalData.deletedIds,
            deletedInventoryIds: finalData.deletedInventoryIds,
          }, activeSid).catch(() => {});
        }
      }
      if (
        recoveredPurchasesCount > 0 ||
        recon.recoveredUnits > 0 ||
        recon.activatedCount > 0 ||
        recon.cleanedSoldUnits > 0 ||
        recon.healedPriceCount > 0
      ) {
        const parts: string[] = [];
        if (recoveredPurchasesCount > 0) parts.push(`${recoveredPurchasesCount} bill(s)`);
        if (recon.recoveredUnits > 0) parts.push(`${recon.recoveredUnits} stock unit(s) synced to Inventory`);
        if (recon.activatedCount > 0) parts.push(`${recon.activatedCount} archived product(s) restored`);
        if (recon.cleanedSoldUnits > 0) parts.push(`${recon.cleanedSoldUnits} sold item(s) cleaned from Inventory`);
        if (recon.healedPriceCount > 0) parts.push(`${recon.healedPriceCount} price(s) synced`);
        showToast(`Recovered & synced: ${parts.join(', ')}!`, 'success');
      } else {
        showToast('Deep scan complete — all available Stock Inward records are already loaded.', 'info');
      }
      return recoveredPurchasesCount + recon.recoveredUnits + recon.activatedCount + recon.cleanedSoldUnits + recon.healedPriceCount;
    } catch (err) {
      console.warn('Recovery scan warning:', err);
      showToast('Could not complete cloud recovery scan', 'warning');
      return 0;
    }
  }, [showToast]);

  const handleRecoverMissingData = useCallback(async (): Promise<number> => {
    const activeSid = DEFAULT_STORE_ID;
    try {
      const { mergedData, totalRecoveredCount } = await recoverAllMissingStoreData(dataRef.current, activeSid);
      setData(prev => ({
        ...mergedData,
        currentUser: prev.currentUser,
        currentRole: prev.currentRole || prev.currentUser?.role || 'admin',
      }));
      if (totalRecoveredCount > 0) {
        showToast(`Recovered ${totalRecoveredCount} missing record(s)!`, 'success');
      } else {
        showToast('Scan complete — no missing records found.', 'info');
      }
      return totalRecoveredCount;
    } catch (err) {
      console.warn('Manual recovery scan warning:', err);
      showToast('Could not complete cloud recovery scan', 'warning');
      return 0;
    }
  }, [showToast]);

  // Expenses Handlers
  const handleSaveExpense = (expenseData: {
    description: string;
    category: string;
    amount: number;
    date: string;
    image?: string;
    paymentMethod?: string;
    accountId?: string;
  }) => {
    if (!hasPermission(data.currentRole || 'admin', 'canManageExpenses', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Expense creation is restricted for your role', 'error');
      return;
    }

    const now = new Date().toISOString();
    const newExp: ExpenseItem = {
      id: generateEntityId('EXP'),
      ...expenseData,
      updatedAt: now,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      expenses: [newExp, ...prev.expenses],
    }));

    saveExpenseItemToFirestore(newExp).catch(err => {
      console.warn('Firestore expense save warning:', err);
    });

    logActivity(
      'Expense',
      `Recorded Expense: ${expenseData.description}`,
      `${data.settings.currency} ${expenseData.amount.toLocaleString()} [${expenseData.category}]${expenseData.paymentMethod ? ` via ${expenseData.paymentMethod}` : ''}`,
      'create',
      newExp.id
    );

    showToast('Expense recorded successfully', 'success');
  };

  const handleDeleteExpense = (id: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteExpenses', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Deleting expenses is restricted for your role', 'error');
      return;
    }

    const now = new Date().toISOString();
    const targetExp = data.expenses.find(e => e.id === id);
    const tombstoneRes = addTombstonesToMap(
      data.deletedIds,
      'expenses',
      [id],
      data.deletedInventoryIds
    );

    setData(prev => {
      const prevTomb = addTombstonesToMap(
        prev.deletedIds,
        'expenses',
        [id],
        prev.deletedInventoryIds
      );
      return {
        ...prev,
        lastModified: now,
        expenses: prev.expenses.filter(e => e.id !== id),
        deletedIds: prevTomb.deletedIds,
        deletedInventoryIds: prevTomb.deletedInventoryIds,
      };
    });

    deleteExpenseItemFromFirestore(id).catch(err => {
      console.warn('Firestore expense delete warning:', err);
    });
    saveRootConfigToFirestore({
      deletedIds: tombstoneRes.deletedIds,
      deletedInventoryIds: tombstoneRes.deletedInventoryIds,
    }).catch(() => {});

    if (targetExp) {
      logActivity(
        'Expense',
        `Deleted Expense: ${targetExp.description}`,
        `Amount: ${data.settings.currency} ${targetExp.amount}`,
        'delete',
        id
      );
    }

    showToast('Expense deleted', 'info');
  };

  const handleAddExpenseCategory = (category: string) => {
    const trimmed = category.trim();
    if (!trimmed) return;
    const currentCats = data.expenseCategories || defaultExpenseCategories;
    if (currentCats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
      showToast('Category already exists', 'warning');
      return;
    }
    const now = new Date().toISOString();
    const updated = [...currentCats, trimmed];
    setData(prev => ({
      ...prev,
      lastModified: now,
      expenseCategoriesUpdatedAt: now,
      expenseCategories: updated,
    }));
    saveRootConfigToFirestore({
      expenseCategories: updated,
      expenseCategoriesUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore expense categories sync warning:', err);
    });
    showToast(`Category "${trimmed}" added`, 'success');
  };

  const handleDeleteExpenseCategory = (category: string): boolean => {
    const inUse = data.expenses.some(e => e.category === category);
    if (inUse) {
      showToast(`Cannot delete category "${category}" because it is in use by expenses`, 'error');
      return false;
    }
    const now = new Date().toISOString();
    const currentCats = data.expenseCategories || defaultExpenseCategories;
    const updated = currentCats.filter(c => c !== category);
    setData(prev => ({
      ...prev,
      lastModified: now,
      expenseCategoriesUpdatedAt: now,
      expenseCategories: updated,
    }));
    saveRootConfigToFirestore({
      expenseCategories: updated,
      expenseCategoriesUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore expense categories sync warning:', err);
    });
    showToast(`Category "${category}" deleted`, 'info');
    return true;
  };

  const handleRenameExpenseCategory = (oldName: string, newName: string): boolean => {
    const cleanOld = oldName.trim();
    const cleanNew = newName.trim();
    if (!cleanOld || !cleanNew) {
      showToast('Category name cannot be empty', 'warning');
      return false;
    }
    if (cleanOld === cleanNew) return true;

    const currentCats = data.expenseCategories || defaultExpenseCategories;
    if (currentCats.some(c => c.toLowerCase() === cleanNew.toLowerCase() && c.toLowerCase() !== cleanOld.toLowerCase())) {
      showToast(`Category "${cleanNew}" already exists`, 'warning');
      return false;
    }

    const now = new Date().toISOString();
    const prevCats = data.expenseCategories || defaultExpenseCategories;
    const updatedCats = prevCats.map(c => (c.toLowerCase() === cleanOld.toLowerCase() ? cleanNew : c));
    if (!updatedCats.some(c => c.toLowerCase() === cleanNew.toLowerCase())) {
      updatedCats.push(cleanNew);
    }

    const updatedExpensesToSync: ExpenseItem[] = [];
    (data.expenses || []).forEach(exp => {
      if ((exp.category || '').trim().toLowerCase() === cleanOld.toLowerCase()) {
        updatedExpensesToSync.push({ ...exp, category: cleanNew, updatedAt: now });
      }
    });

    setData(prev => ({
      ...prev,
      lastModified: now,
      expenseCategoriesUpdatedAt: now,
      expenseCategories: updatedCats,
      expenses: (prev.expenses || []).map(exp =>
        (exp.category || '').trim().toLowerCase() === cleanOld.toLowerCase()
          ? { ...exp, category: cleanNew, updatedAt: now }
          : exp
      ),
    }));

    saveRootConfigToFirestore({
      expenseCategories: updatedCats,
      expenseCategoriesUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore expense category rename sync warning:', err);
    });
    updatedExpensesToSync.forEach(exp => {
      saveExpenseItemToFirestore(exp).catch(err => {
        console.warn('Firestore expense item rename sync warning:', err);
      });
    });

    logActivity(
      'Expense',
      `Renamed Expense Category: ${cleanOld} → ${cleanNew}`,
      `Updated across ${updatedExpensesToSync.length} expense record(s)`,
      'update'
    );
    showToast(`Expense category renamed to "${cleanNew}"`, 'success');
    return true;
  };

  // Daily Closing Handlers
  const handleSaveDailyClosing = (record: Omit<DailyClosingRecord, 'id'>) => {
    if (!hasPermission(data.currentRole || 'admin', 'canManageDailyClosing', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Daily closing modification is restricted for your role', 'error');
      return;
    }

    const now = new Date().toISOString();
    const newRecordId = generateEntityId('DCL');
    const existingList = data.dailyClosings || [];
    const existingIndex = existingList.findIndex(r => r.date === record.date);
    let savedRecord: DailyClosingRecord;
    let syncedClosings: DailyClosingRecord[];

    if (existingIndex >= 0) {
      savedRecord = { ...existingList[existingIndex], ...record, updatedAt: now };
      syncedClosings = existingList.map((r, idx) => (idx === existingIndex ? savedRecord : r));
    } else {
      savedRecord = { id: newRecordId, ...record, updatedAt: now };
      syncedClosings = [savedRecord, ...existingList];
    }

    setData(prev => ({
      ...prev,
      lastModified: now,
      dailyClosings: syncedClosings,
    }));

    saveDailyClosingToFirestore(savedRecord, DEFAULT_STORE_ID).catch(() => {});

    logActivity(
      'Closing',
      `Performed Daily Closing: ${record.date}`,
      `Cash: ${data.settings.currency} ${record.totalCash.toLocaleString()} | Total: ${data.settings.currency} ${record.grandTotal.toLocaleString()}`,
      'create'
    );

    showToast('Daily closing saved successfully', 'success');
  };

  const handleDeleteDailyClosing = (id: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteDailyClosing', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Deleting historical daily closings is restricted for your role', 'error');
      return;
    }

    const now = new Date().toISOString();
    const target = (data.dailyClosings || []).find(r => r.id === id);
    const idsToTombstone = Array.from(new Set([id, target?.date].filter(Boolean) as string[]));
    const tombstoneRes = addTombstonesToMap(
      data.deletedIds,
      'dailyClosings',
      idsToTombstone,
      data.deletedInventoryIds
    );

    setData(prev => {
      const prevTomb = addTombstonesToMap(
        prev.deletedIds,
        'dailyClosings',
        idsToTombstone,
        prev.deletedInventoryIds
      );
      return {
        ...prev,
        lastModified: now,
        dailyClosings: (prev.dailyClosings || []).filter(r => r.id !== id),
        deletedIds: prevTomb.deletedIds,
        deletedInventoryIds: prevTomb.deletedInventoryIds,
      };
    });

    deleteDailyClosingFromFirestore(id, DEFAULT_STORE_ID).catch(() => {});
    saveRootConfigToFirestore(
      {
        deletedIds: tombstoneRes.deletedIds,
        deletedInventoryIds: tombstoneRes.deletedInventoryIds,
      },
      DEFAULT_STORE_ID
    ).catch(() => {});

    showToast('Daily closing record deleted', 'info');
  };

  const handleAddOnlineAccount = (acc: Omit<OnlineAccount, 'id'>) => {
    const now = new Date().toISOString();
    const newAccount: OnlineAccount = {
      id: generateEntityId('OA'),
      showInPos: acc.showInPos ?? true,
      updatedAt: now,
      ...acc,
    };

    const updatedOnlineAccounts = [...(data.onlineAccounts || []), newAccount];
    setData(prev => ({
      ...prev,
      lastModified: now,
      onlineAccountsUpdatedAt: now,
      onlineAccounts: updatedOnlineAccounts,
    }));

    saveRootConfigToFirestore({
      onlineAccounts: updatedOnlineAccounts,
      onlineAccountsUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore online account creation sync warning:', err);
    });

    logActivity(
      'Settings',
      `Added Online Account: ${acc.name}`,
      `Type: ${acc.bankType || 'Digital Wallet'}${acc.accountNumber ? ` (${acc.accountNumber})` : ''}`,
      'create',
      newAccount.id
    );

    showToast(`Online account "${acc.name}" added`, 'success');
  };

  const handleUpdateOnlineAccount = (updatedAcc: OnlineAccount, silent = false) => {
    const now = new Date().toISOString();
    const nextAcc: OnlineAccount = {
      ...updatedAcc,
      updatedAt: now,
    };
    const updatedOnlineAccounts = (data.onlineAccounts || []).map(a =>
      a.id === nextAcc.id ? nextAcc : a
    );
    setData(prev => ({
      ...prev,
      lastModified: now,
      onlineAccountsUpdatedAt: now,
      onlineAccounts: (prev.onlineAccounts || []).map(a => (a.id === nextAcc.id ? nextAcc : a)),
    }));

    saveRootConfigToFirestore({
      onlineAccounts: updatedOnlineAccounts,
      onlineAccountsUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore online account update sync warning:', err);
    });

    if (!silent) {
      logActivity(
        'Settings',
        `Updated Online Account: ${nextAcc.name}`,
        `Type: ${nextAcc.bankType || 'Digital Wallet'}${nextAcc.accountNumber ? ` (${nextAcc.accountNumber})` : ''} | POS Cart: ${nextAcc.showInPos === false ? 'Hidden' : 'Visible'}`,
        'update',
        nextAcc.id
      );
      showToast(`Account "${nextAcc.name}" updated`, 'success');
    }
  };

  const handleDeleteOnlineAccount = (id: string) => {
    const now = new Date().toISOString();
    const acc = (data.onlineAccounts || []).find(a => a.id === id);
    const updatedOnlineAccounts = (data.onlineAccounts || []).filter(a => a.id !== id);
    setData(prev => ({
      ...prev,
      lastModified: now,
      onlineAccountsUpdatedAt: now,
      onlineAccounts: updatedOnlineAccounts,
    }));

    saveRootConfigToFirestore({
      onlineAccounts: updatedOnlineAccounts,
      onlineAccountsUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore online account deletion sync warning:', err);
    });

    if (acc) {
      logActivity('Settings', `Deleted Online Account: ${acc.name}`, 'Account removed from daily closing', 'delete', id);
    }

    showToast('Online account removed', 'info');
  };

  const findPurchaseInventoryMatchIndex = (list: InventoryItem[], purchaseItem: PurchaseItem): number => {
    const normStr = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const baseStr = (s?: string) => normStr(s).replace(/\s*\([^)]*\)\s*$/, '').trim();
    const pName = normStr(purchaseItem.name);
    const pBase = baseStr(purchaseItem.name);
    const pCat = normStr(purchaseItem.category);
    const pBarcode = normStr(purchaseItem.barcode);

    // Never merge separate Used Mobiles into a single product card by name — each piece has its own Cost, Sale, Seller & Condition
    if (isUsedCategory(pCat)) {
      return -1;
    }

    // Always prefer ACTIVE (non-ARCHIVED) inventory items first so archived duplicates never swallow new Stock Inward units
    for (const includeArchived of [false, true]) {
      const eligible = (inv: InventoryItem) => includeArchived || inv.status !== 'ARCHIVED';

      if (pBarcode) {
        const bcIdx = list.findIndex(
          inv =>
            eligible(inv) &&
            normStr(inv.barcode) === pBarcode &&
            (!pCat || !normStr(inv.category) || normStr(inv.category) === pCat)
        );
        if (bcIdx >= 0) return bcIdx;
      }

      if (pCat) {
        const exactCatIdx = list.findIndex(
          inv => eligible(inv) && normStr(inv.name) === pName && normStr(inv.category) === pCat
        );
        if (exactCatIdx >= 0) return exactCatIdx;
      }

      const compatCatIdx = list.findIndex(
        inv =>
          eligible(inv) &&
          normStr(inv.name) === pName &&
          (!pCat || !normStr(inv.category) || normStr(inv.category) === pCat)
      );
      if (compatCatIdx >= 0) return compatCatIdx;

      if (pBase && pCat) {
        const baseCatIdx = list.findIndex(
          inv => eligible(inv) && baseStr(inv.name) === pBase && normStr(inv.category) === pCat
        );
        if (baseCatIdx >= 0) return baseCatIdx;
      }
    }

    return -1;
  };

  const applyPurchaseItemToInventory = (
    list: InventoryItem[],
    purchaseItem: PurchaseItem,
    now: string,
    defaultCategory: string
  ): { nextList: InventoryItem[]; changedItem: InventoryItem; imeiEntry: { id: string; name: string; category?: string; imei?: string; imeis?: string[] } } => {
    const norm = (s?: string) => (s || '').trim().toLowerCase();
    const normSpec = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, '');
    const splitImeis = (imeis?: string[], imei?: string) =>
      Array.from(
        new Set([
          ...(imeis || []),
          ...(imei ? imei.split(',') : []),
        ].map(s => s.trim()).filter(Boolean))
      );

    const matchIndex = findPurchaseInventoryMatchIndex(list, purchaseItem);
    const addQty = Math.max(0, Number(purchaseItem.qty) || 0);
    const newImeis = splitImeis(purchaseItem.imeis, purchaseItem.imei);
    const pNote = (purchaseItem.note || '').trim();
    const pCost = Number(purchaseItem.costPrice) || 0;
    const pSaleInput = purchaseItem.salePrice && Number(purchaseItem.salePrice) > 0 ? Number(purchaseItem.salePrice) : undefined;
    const pWholesale =
      purchaseItem.wholesalePrice !== undefined && Number(purchaseItem.wholesalePrice) > 0
        ? Number(purchaseItem.wholesalePrice)
        : undefined;

    if (matchIndex >= 0) {
      const existing = list[matchIndex];
      const existingImeis = splitImeis(existing.imeis, existing.imei);
      const combinedImeis = Array.from(new Set([...existingImeis, ...newImeis]));

      const targetCategory = purchaseItem.category || existing.category;
      const shouldSyncOldPrices = !isUsedCategory(targetCategory);
      const hasNewSale = pSaleInput !== undefined;
      const hasNewWholesale = pWholesale !== undefined;

      // For new incoming batches, do NOT inherit old sale/wholesale price if user intentionally left them unadjusted (0)
      const resolvedBatchSale = hasNewSale ? pSaleInput! : 0;
      const resolvedBatchWholesale = hasNewWholesale
        ? pWholesale!
        : existing.wholesalePrice !== undefined && Number(existing.wholesalePrice) > 0
        ? 0
        : undefined;

      const hasExistingVariants = Boolean(existing.variants && existing.variants.length > 0);
      const existingWholesaleNum = existing.wholesalePrice !== undefined ? Number(existing.wholesalePrice) : undefined;

      const priceDiffersFromExisting =
        (pCost > 0 && pCost !== Number(existing.costPrice || 0)) ||
        (hasNewSale
          ? Math.round(pSaleInput!) !== Math.round(Number(existing.salePrice || 0))
          : Number(existing.salePrice || 0) > 0) ||
        (hasNewWholesale
          ? pWholesale !== existingWholesaleNum
          : Boolean(existingWholesaleNum && existingWholesaleNum > 0));
      const specsDifferFromExisting =
        norm(purchaseItem.ram) !== norm(existing.ram) ||
        norm(purchaseItem.storage) !== norm(existing.storage) ||
        norm(purchaseItem.color) !== norm(existing.color);
      const noteDiffersFromExisting = norm(pNote) !== norm(existing.note);
      const hasAnyVariantSignals = Boolean(
        purchaseItem.ram ||
          purchaseItem.storage ||
          purchaseItem.color ||
          newImeis.length > 0 ||
          pNote ||
          priceDiffersFromExisting
      );

      let updatedVariants: MobileVariant[] | undefined = hasExistingVariants ? [...existing.variants!] : undefined;

      // Preserve pre-existing stock as Variant #1 when incoming stock has different prices, specs, note, or variant traits
      if (!updatedVariants && existing.qty > 0 && (priceDiffersFromExisting || specsDifferFromExisting || noteDiffersFromExisting || hasAnyVariantSignals)) {
        updatedVariants = [
          {
            id: generateEntityId('VAR'),
            ram: existing.ram || '',
            storage: existing.storage || '',
            color: existing.color || '',
            costPrice: existing.costPrice,
            salePrice: existing.salePrice,
            wholesalePrice: existing.wholesalePrice,
            qty: existing.qty,
            imeis: existingImeis,
            note: existing.note || undefined,
          },
        ];
      }

      // Automatically sync old stock's Sale & Wholesale prices to new stock's prices (for all categories EXCEPT Used Android)
      if (updatedVariants && shouldSyncOldPrices && (hasNewSale || hasNewWholesale)) {
        const incomingRam = normSpec(purchaseItem.ram);
        const incomingStorage = normSpec(purchaseItem.storage);
        const hasIncomingMemSpec = Boolean(incomingRam || incomingStorage);

        updatedVariants = updatedVariants.map(v => {
          const vRam = normSpec(v.ram);
          const vSto = normSpec(v.storage);
          const specMatches =
            !hasIncomingMemSpec ||
            (!vRam && !vSto) ||
            (vRam === incomingRam && vSto === incomingStorage);
          if (!specMatches) return v;

          return {
            ...v,
            salePrice: hasNewSale ? pSaleInput! : v.salePrice,
            wholesalePrice: hasNewWholesale ? pWholesale! : v.wholesalePrice,
            autoSalePrice: hasNewSale ? false : v.autoSalePrice,
            autoWholesalePrice: hasNewWholesale ? false : v.autoWholesalePrice,
          };
        });
      }

      if (updatedVariants) {
        const vIdx = updatedVariants.findIndex(v => {
          const specsMatch =
            normSpec(v.ram) === normSpec(purchaseItem.ram) &&
            normSpec(v.storage) === normSpec(purchaseItem.storage) &&
            normSpec(v.color) === normSpec(purchaseItem.color);
          if (!specsMatch) return false;

          const vCost = v.costPrice !== '' && v.costPrice !== undefined ? Number(v.costPrice) : existing.costPrice;
          const vSale = v.salePrice !== '' && v.salePrice !== undefined ? Number(v.salePrice) : existing.salePrice;
          const vWholesale =
            v.wholesalePrice !== '' && v.wholesalePrice !== undefined
              ? Number(v.wholesalePrice)
              : existing.wholesalePrice;

          const costMatches = pCost <= 0 || Number(vCost) === pCost;
          const saleMatches = Math.round(Number(vSale || 0)) === Math.round(resolvedBatchSale);
          const wholesaleMatches =
            resolvedBatchWholesale === undefined
              ? vWholesale === undefined || Number(vWholesale) === 0
              : vWholesale !== undefined && Number(vWholesale) === resolvedBatchWholesale;
          const noteMatches = norm(v.note) === norm(pNote);

          return costMatches && saleMatches && wholesaleMatches && noteMatches;
        });

        if (vIdx >= 0) {
          const targetV = updatedVariants[vIdx];
          updatedVariants[vIdx] = {
            ...targetV,
            qty: (Number(targetV.qty) || 0) + addQty,
            imeis: Array.from(new Set([...(targetV.imeis || []), ...newImeis])),
            note: targetV.note || (pNote || undefined),
          };
        } else {
          updatedVariants.push({
            id: generateEntityId('VAR'),
            ram: purchaseItem.ram || '',
            storage: purchaseItem.storage || '',
            color: purchaseItem.color || '',
            costPrice: pCost > 0 ? pCost : existing.costPrice,
            salePrice: resolvedBatchSale,
            wholesalePrice: resolvedBatchWholesale,
            qty: addQty,
            imeis: newImeis,
            note: pNote || undefined,
          });
        }

        updatedVariants = updatedVariants.filter(
          v => (Number(v.qty) || 0) > 0 || (Array.isArray(v.imeis) && v.imeis.filter(Boolean).length > 0)
        );
      }

      const shouldKeepExistingTopPrices = existing.qty > 0;
      let nextTopSale = !shouldKeepExistingTopPrices
        ? resolvedBatchSale
        : (shouldSyncOldPrices || Number(existing.salePrice || 0) <= 0) && hasNewSale
        ? pSaleInput!
        : existing.salePrice;
      let nextTopWholesale = !shouldKeepExistingTopPrices
        ? pWholesale
        : (shouldSyncOldPrices || Number(existing.wholesalePrice || 0) <= 0) && hasNewWholesale
        ? pWholesale!
        : existing.wholesalePrice;

      if (updatedVariants && updatedVariants.length === 1) {
        const onlyVar = updatedVariants[0];
        if (Number(nextTopSale || 0) <= 0 && Number(onlyVar.salePrice || 0) > 0) {
          nextTopSale = Number(onlyVar.salePrice);
        }
        if (
          Number(nextTopWholesale || 0) <= 0 &&
          onlyVar.wholesalePrice !== undefined &&
          Number(onlyVar.wholesalePrice) > 0
        ) {
          nextTopWholesale = Number(onlyVar.wholesalePrice);
        }
      }

      const updatedQty = Math.max(0, Number(existing.qty) || 0) + addQty;
      const updatedItem: InventoryItem = {
        ...existing,
        category: purchaseItem.category || existing.category,
        qty: updatedQty,
        costPrice: shouldKeepExistingTopPrices ? existing.costPrice : pCost > 0 ? pCost : existing.costPrice,
        salePrice: nextTopSale,
        wholesalePrice: nextTopWholesale,
        ram: shouldKeepExistingTopPrices ? existing.ram || purchaseItem.ram : purchaseItem.ram || existing.ram,
        storage: shouldKeepExistingTopPrices ? existing.storage || purchaseItem.storage : purchaseItem.storage || existing.storage,
        color: shouldKeepExistingTopPrices ? existing.color || purchaseItem.color : purchaseItem.color || existing.color,
        note: shouldKeepExistingTopPrices ? existing.note : pNote || existing.note,
        variants: updatedVariants && updatedVariants.length > 0 ? updatedVariants : undefined,
        barcode: purchaseItem.barcode || existing.barcode,
        imei: combinedImeis[0] || existing.imei,
        imeis: combinedImeis.length > 0 ? combinedImeis : undefined,
        // Always ensure restocked items become ACTIVE so they appear in Inventory & POS even if previously archived
        status: addQty > 0 ? 'ACTIVE' : existing.status || 'ACTIVE',
        updatedAt: now,
      };

      const nextList = [...list];
      nextList[matchIndex] = updatedItem;
      return {
        nextList,
        changedItem: updatedItem,
        imeiEntry: {
          id: existing.id,
          name: updatedItem.name,
          category: updatedItem.category,
          imeis: newImeis,
        },
      };
    }

    const newItemId = generateEntityId('STK');
    const resolvedNewSale = pSaleInput ?? 0;
    const hasMobileSpecs = Boolean(purchaseItem.ram || purchaseItem.storage || purchaseItem.color || newImeis.length > 0);
    const newItem: InventoryItem = {
      id: newItemId,
      name: purchaseItem.name,
      category: purchaseItem.category || defaultCategory,
      costPrice: pCost,
      salePrice: resolvedNewSale,
      wholesalePrice: pWholesale,
      qty: addQty,
      ram: purchaseItem.ram,
      storage: purchaseItem.storage,
      color: purchaseItem.color,
      note: pNote || undefined,
      variants: hasMobileSpecs
        ? [
            {
              id: generateEntityId('VAR'),
              ram: purchaseItem.ram || '',
              storage: purchaseItem.storage || '',
              color: purchaseItem.color || '',
              costPrice: pCost,
              salePrice: resolvedNewSale,
              wholesalePrice: pWholesale,
              qty: addQty,
              imeis: newImeis,
              note: pNote || undefined,
            },
          ]
        : undefined,
      barcode: purchaseItem.barcode,
      imei: newImeis[0] || purchaseItem.imei,
      imeis: newImeis.length > 0 ? newImeis : purchaseItem.imeis,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };

    return {
      nextList: [newItem, ...list],
      changedItem: newItem,
      imeiEntry: {
        id: newItem.id,
        name: newItem.name,
        category: newItem.category,
        imeis: newImeis,
      },
    };
  };

  // Safe, idempotent reconciler: applies any active Stock Inward items/IMEIs missing from Inventory
  // without ever duplicating items already in Inventory or already sold.
  const getReconciledNonImeiKey = (storeId: string) => `mobile_pos_inward_reconciled_v1_${storeId}`;

  const readReconciledNonImeiSet = (storeId: string): Set<string> => {
    try {
      const raw = localStorage.getItem(getReconciledNonImeiKey(storeId));
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
    } catch {
      return new Set();
    }
  };

  const writeReconciledNonImeiSet = (storeId: string, set: Set<string>): void => {
    try {
      const arr = Array.from(set).slice(-3000);
      localStorage.setItem(getReconciledNonImeiKey(storeId), JSON.stringify(arr));
    } catch {
      // ignore storage quota
    }
  };

  const reconcileMissingPurchasesToInventory = (
    sourceData: AppData,
    storeId: string = DEFAULT_STORE_ID
  ): {
    changed: boolean;
    nextData: AppData;
    changedItems: InventoryItem[];
    changedImeis: import('./types').ImeiRecord[];
    recoveredUnits: number;
    activatedCount: number;
    cleanedSoldUnits: number;
    healedPriceCount: number;
    tombstonesChanged: boolean;
  } => {
    const parseMsLocal = (val?: string): number => {
      if (!val) return 0;
      const t = Date.parse(val);
      return Number.isFinite(t) ? t : 0;
    };
    const normStr = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');

    const now = new Date().toISOString();
    const defaultCat = sourceData.categories?.[0] || 'Android Mobile';

    // Step 0: Purge any actively SOLD IMEIs still lingering in inventory and repair stale imeiRecords FIRST
    const repairRes = repairSoldImeiConsistency({
      inventory: sourceData.inventory || [],
      imeiRecords: sourceData.imeiRecords || [],
      sales: sourceData.sales || [],
      salesReturns: sourceData.salesReturns || [],
      supplierPurchases: sourceData.supplierPurchases || [],
      now,
    });

    let workingInventory = [...repairRes.inventory];
    let nextImeiRecords = [...repairRes.imeiRecords];
    const changedItemsMap = new Map<string, InventoryItem>();
    repairRes.changedItems.forEach(item => changedItemsMap.set(item.id, item));
    const cleanedSoldUnits = Math.max(repairRes.cleanedQtyCount, repairRes.cleanedImeisCount);

    const soldImeiSet = new Set<string>(repairRes.activeSoldMap.keys());
    const purchases = sourceData.supplierPurchases || [];

    if (purchases.length === 0) {
      let emptyPathHealed = 0;
      workingInventory = workingInventory.map(inv => {
        if (inv.status === 'ARCHIVED' || !inv.variants || inv.variants.length !== 1) return inv;
        const v0 = inv.variants[0];
        const topS = Number(inv.salePrice) || 0;
        const vS = Number(v0.salePrice) || 0;
        const topW = Number(inv.wholesalePrice) || 0;
        const vW = Number(v0.wholesalePrice) || 0;
        if (
          (topS > 0 && vS <= 0) ||
          (vS > 0 && topS <= 0) ||
          (topW > 0 && vW <= 0) ||
          (vW > 0 && topW <= 0)
        ) {
          const syncedInv: InventoryItem = {
            ...inv,
            salePrice: topS > 0 ? topS : vS,
            wholesalePrice: topW > 0 ? topW : vW > 0 ? vW : inv.wholesalePrice,
            variants: [
              {
                ...v0,
                salePrice: vS > 0 ? vS : topS,
                wholesalePrice: vW > 0 ? vW : topW > 0 ? topW : v0.wholesalePrice,
                autoSalePrice: vS > 0 ? v0.autoSalePrice : false,
                autoWholesalePrice: vW > 0 ? v0.autoWholesalePrice : false,
              },
            ],
            updatedAt: now,
          };
          changedItemsMap.set(syncedInv.id, syncedInv);
          emptyPathHealed++;
          return syncedInv;
        }
        return inv;
      });
      const changedImeis = diffChangedImeiRecords(sourceData.imeiRecords || [], nextImeiRecords);
      const changedItems = Array.from(changedItemsMap.values());
      if (changedItems.length === 0 && changedImeis.length === 0) {
        return {
          changed: false,
          nextData: sourceData,
          changedItems: [],
          changedImeis: [],
          recoveredUnits: 0,
          activatedCount: 0,
          cleanedSoldUnits: 0,
          healedPriceCount: 0,
          tombstonesChanged: false,
        };
      }
      return {
        changed: true,
        nextData: {
          ...sourceData,
          lastModified: now,
          inventory: workingInventory,
          imeiRecords: nextImeiRecords,
        },
        changedItems,
        changedImeis,
        recoveredUnits: 0,
        activatedCount: 0,
        cleanedSoldUnits,
        healedPriceCount: emptyPathHealed,
        tombstonesChanged: false,
      };
    }

    const soldProductNames = new Set<string>();
    (sourceData.salesReturns || []).forEach(ret => {
      (ret.items || []).forEach(ri => {
        if (ri.name) soldProductNames.add(normStr(ri.name));
      });
    });
    (sourceData.sales || []).forEach(s => {
      if (s.status === 'CANCELLED') return;
      (s.items || []).forEach(si => {
        if (si.name) soldProductNames.add(normStr(si.name));
      });
    });

    // 2. Map active purchases & IMEIs
    const activePurchases = [...purchases]
      .filter(p => p && p.status !== 'REVERSED')
      .sort((a, b) => parseMsLocal(a.date || a.updatedAt) - parseMsLocal(b.date || b.updatedAt));

    const activePurchaseImeiLatestMs = new Map<string, number>();
    activePurchases.forEach(p => {
      const pMs = parseMsLocal(p.updatedAt || p.date);
      (p.items || []).forEach(it => {
        extractItemImeis(it).forEach(im => {
          const low = im.toLowerCase();
          const prev = activePurchaseImeiLatestMs.get(low) || 0;
          if (pMs >= prev) activePurchaseImeiLatestMs.set(low, pMs);
        });
      });
    });

    let nextDeletedIds = sourceData.deletedIds;
    let nextDeletedInventoryIds = sourceData.deletedInventoryIds;
    let tombstonesChanged = false;
    let activatedCount = 0;
    let recoveredUnits = 0;

    // Pass 1: Reactivate any ARCHIVED item whose UNSOLD stock came from an active purchase
    workingInventory = workingInventory.map(inv => {
      if (inv.status !== 'ARCHIVED' || (Number(inv.qty) || 0) <= 0) return inv;
      const invImeis = extractItemImeis(inv);
      const maxPurchaseMs = invImeis.reduce((best, im) => {
        const low = im.toLowerCase();
        if (soldImeiSet.has(low)) return best;
        return Math.max(best, activePurchaseImeiLatestMs.get(low) || 0);
      }, 0);
      const invMs = parseMsLocal(inv.updatedAt || inv.createdAt);
      if (maxPurchaseMs > 0 && (invMs === 0 || invMs <= maxPurchaseMs + 10000)) {
        const reactivated: InventoryItem = { ...inv, status: 'ACTIVE', updatedAt: now };
        changedItemsMap.set(reactivated.id, reactivated);
        const tombRes = removeTombstoneFromMap(nextDeletedIds, 'inventory', inv.id, nextDeletedInventoryIds);
        if (tombRes.deletedIds !== nextDeletedIds || tombRes.deletedInventoryIds !== nextDeletedInventoryIds) {
          nextDeletedIds = tombRes.deletedIds;
          nextDeletedInventoryIds = tombRes.deletedInventoryIds;
          tombstonesChanged = true;
        }
        activatedCount++;
        return reactivated;
      }
      return inv;
    });

    // Build all IMEIs currently present in inventory
    const invImeiSet = new Set<string>();
    workingInventory.forEach(inv => {
      extractItemImeis(inv).forEach(im => invImeiSet.add(im.toLowerCase()));
    });

    const reconciledNonImeiSet = readReconciledNonImeiSet(storeId);
    let nonImeiSetMutated = false;

    const imeiRegGroups = new Map<
      string,
      {
        billNo: string;
        partyName: string;
        entries: { id: string; name: string; category?: string; imei?: string; imeis?: string[] }[];
      }
    >();

    // Pass 2: Recover missing unsold Stock Inward units cleanly (never resurrecting sold items/IMEIs)
    for (const p of activePurchases) {
      const billKey = p.id || p.billNo;
      for (let idx = 0; idx < (p.items || []).length; idx++) {
        const purchaseItem = p.items[idx];
        const qtyNum = Number(purchaseItem.qty) || 0;
        if (qtyNum <= 0 || !purchaseItem.name?.trim()) continue;

        const pImeis = extractItemImeis(purchaseItem);
        if (pImeis.length > 0) {
          const seenLine = new Set<string>();
          const missingImeis: string[] = [];
          let alreadyInInvCount = 0;
          let alreadySoldCount = 0;

          for (const im of pImeis) {
            const low = im.toLowerCase();
            if (seenLine.has(low)) continue;
            seenLine.add(low);

            if (invImeiSet.has(low)) {
              alreadyInInvCount++;
              continue;
            }
            if (soldImeiSet.has(low)) {
              alreadySoldCount++;
              continue;
            }
            missingImeis.push(im);
          }

          if (missingImeis.length > 0) {
            const hasExistingMatch = findPurchaseInventoryMatchIndex(workingInventory, purchaseItem) >= 0;
            const applyQty =
              pImeis.length < qtyNum &&
              alreadyInInvCount === 0 &&
              alreadySoldCount === 0 &&
              !hasExistingMatch &&
              !soldProductNames.has(normStr(purchaseItem.name))
                ? qtyNum
                : missingImeis.length;

            const res = applyPurchaseItemToInventory(
              workingInventory,
              {
                ...purchaseItem,
                qty: applyQty,
                imeis: missingImeis,
                imei: missingImeis.join(', '),
              },
              now,
              defaultCat
            );
            workingInventory = res.nextList;
            changedItemsMap.set(res.changedItem.id, res.changedItem);
            missingImeis.forEach(im => invImeiSet.add(im.toLowerCase()));
            recoveredUnits += applyQty;

            const tombRes = removeTombstoneFromMap(
              nextDeletedIds,
              'inventory',
              res.changedItem.id,
              nextDeletedInventoryIds
            );
            if (tombRes.deletedIds !== nextDeletedIds || tombRes.deletedInventoryIds !== nextDeletedInventoryIds) {
              nextDeletedIds = tombRes.deletedIds;
              nextDeletedInventoryIds = tombRes.deletedInventoryIds;
              tombstonesChanged = true;
            }

            const gKey = `${p.billNo || ''}:::${p.partyName || ''}`;
            const group = imeiRegGroups.get(gKey) || {
              billNo: p.billNo || '',
              partyName: p.partyName || '',
              entries: [],
            };
            group.entries.push(res.imeiEntry);
            imeiRegGroups.set(gKey, group);
          }
        } else if (billKey) {
          const lineKey = purchaseItem.id ? `${billKey}::id:${purchaseItem.id}` : `${billKey}::${idx}`;
          const legacyKey = `${billKey}::${idx}`;
          if (reconciledNonImeiSet.has(lineKey) || reconciledNonImeiSet.has(legacyKey)) continue;

          const matchIdx = findPurchaseInventoryMatchIndex(workingInventory, purchaseItem);
          if (matchIdx < 0 && !soldProductNames.has(normStr(purchaseItem.name))) {
            const res = applyPurchaseItemToInventory(
              workingInventory,
              { ...purchaseItem, qty: qtyNum },
              now,
              defaultCat
            );
            workingInventory = res.nextList;
            changedItemsMap.set(res.changedItem.id, res.changedItem);
            recoveredUnits += qtyNum;

            const tombRes = removeTombstoneFromMap(
              nextDeletedIds,
              'inventory',
              res.changedItem.id,
              nextDeletedInventoryIds
            );
            if (tombRes.deletedIds !== nextDeletedIds || tombRes.deletedInventoryIds !== nextDeletedInventoryIds) {
              nextDeletedIds = tombRes.deletedIds;
              nextDeletedInventoryIds = tombRes.deletedInventoryIds;
              tombstonesChanged = true;
            }
          }
          // Mark as reconciled whenever inventory already exists OR product has sales history
          // so editing a bill or multi-device sync never double-adds non-IMEI sold stock
          reconciledNonImeiSet.add(lineKey);
          reconciledNonImeiSet.add(legacyKey);
          nonImeiSetMutated = true;
        }
      }
    }

    if (nonImeiSetMutated) {
      writeReconciledNonImeiSet(storeId, reconciledNonImeiSet);
    }

    // Pass 3: Idempotent Missing/Zero Price Healing from Active Stock Inward & Single-Variant Sync
    // Fixes any product/variant stuck with <= 0 price when its active Stock Inward bill (or top/single variant) already has > 0 price.
    let healedPriceCount = 0;
    const normSpec = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, '');

    const healInventoryPricesFromPurchase = (
      inv: InventoryItem,
      pSale: number,
      pWholesale: number,
      purchaseItem: PurchaseItem,
      unsoldImeiLowSet: Set<string>
    ): InventoryItem | null => {
      if (inv.status === 'ARCHIVED') return null;
      if ((Number(inv.qty) || 0) <= 0 && extractItemImeis(inv).length === 0) return null;

      let mutated = false;
      let nextTopSale = inv.salePrice;
      let nextTopWholesale = inv.wholesalePrice;
      let nextVariants = inv.variants;

      const isUsed = isUsedCategory(purchaseItem.category || inv.category);
      const pRam = normSpec(purchaseItem.ram);
      const pStorage = normSpec(purchaseItem.storage);
      const pColor = normSpec(purchaseItem.color);
      const hasPColor = Boolean(pColor);

      if (inv.variants && inv.variants.length > 0) {
        const anyVarHasUnsoldImei =
          unsoldImeiLowSet.size > 0 &&
          inv.variants.some(v =>
            (v.imeis || []).some(im => unsoldImeiLowSet.has(im.trim().toLowerCase()))
          );
        const hasExactColorMatch =
          hasPColor &&
          inv.variants.some(
            v =>
              (!pRam || !normSpec(v.ram) || normSpec(v.ram) === pRam) &&
              (!pStorage || !normSpec(v.storage) || normSpec(v.storage) === pStorage) &&
              normSpec(v.color) === pColor
          );

        const updatedVars = inv.variants.map(v => {
          const vImeis = Array.isArray(v.imeis)
            ? v.imeis.map(im => im.trim().toLowerCase()).filter(Boolean)
            : [];
          const imeiMatch = unsoldImeiLowSet.size > 0 && vImeis.some(im => unsoldImeiLowSet.has(im));

          let specMatch = false;
          if (!isUsed) {
            const vRam = normSpec(v.ram);
            const vStorage = normSpec(v.storage);
            const vColor = normSpec(v.color);
            const memMatches =
              (!pRam && !pStorage) ||
              (!vRam && !vStorage) ||
              (vRam === pRam && vStorage === pStorage);
            const colorMatches =
              !hasExactColorMatch || !hasPColor || !vColor || vColor === pColor;
            specMatch = memMatches && colorMatches;
          }

          const isMatch = anyVarHasUnsoldImei
            ? imeiMatch
            : isUsed
            ? inv.variants!.length === 1
            : specMatch;
          if (!isMatch) return v;

          const hasStockInVar = (Number(v.qty) || 0) > 0 || vImeis.length > 0;
          if (!hasStockInVar && inv.variants!.length > 1) return v;

          let varChanged = false;
          let vSale = v.salePrice;
          let vWholesale = v.wholesalePrice;
          let vAutoSale = v.autoSalePrice;
          let vAutoWs = v.autoWholesalePrice;

          if (pSale > 0 && !(Number(v.salePrice) > 0)) {
            vSale = pSale;
            vAutoSale = false;
            varChanged = true;
          }
          if (pWholesale > 0 && !(Number(v.wholesalePrice) > 0)) {
            vWholesale = pWholesale;
            vAutoWs = false;
            varChanged = true;
          }

          if (!varChanged) return v;
          mutated = true;
          return {
            ...v,
            salePrice: vSale,
            wholesalePrice: vWholesale,
            autoSalePrice: vAutoSale,
            autoWholesalePrice: vAutoWs,
          };
        });

        if (mutated) {
          nextVariants = updatedVars;
        }
      }

      if (pSale > 0 && !(Number(inv.salePrice) > 0)) {
        nextTopSale = pSale;
        mutated = true;
      }
      if (pWholesale > 0 && !(Number(inv.wholesalePrice) > 0)) {
        nextTopWholesale = pWholesale;
        mutated = true;
      }

      if (!mutated) return null;
      return {
        ...inv,
        salePrice: nextTopSale,
        wholesalePrice: nextTopWholesale,
        variants: nextVariants,
        updatedAt: now,
      };
    };

    const imeiToInvIdx = new Map<string, number>();
    workingInventory.forEach((inv, idx) => {
      if (inv.status === 'ARCHIVED') return;
      extractItemImeis(inv).forEach(im => {
        const low = im.toLowerCase();
        if (!imeiToInvIdx.has(low)) imeiToInvIdx.set(low, idx);
      });
    });

    const healedIdsInPass3 = new Set<string>();
    for (const p of activePurchases) {
      for (const purchaseItem of p.items || []) {
        const pSale = Number(purchaseItem.salePrice) > 0 ? Number(purchaseItem.salePrice) : 0;
        const pWholesale =
          purchaseItem.wholesalePrice !== undefined && Number(purchaseItem.wholesalePrice) > 0
            ? Number(purchaseItem.wholesalePrice)
            : 0;
        if (pSale <= 0 && pWholesale <= 0) continue;

        const pImeis = extractItemImeis(purchaseItem);
        const unsoldImeiLowSet = new Set(
          pImeis.map(im => im.toLowerCase()).filter(low => !soldImeiSet.has(low))
        );

        const targetInvIndices = new Set<number>();
        if (pImeis.length > 0) {
          unsoldImeiLowSet.forEach(low => {
            const idx = imeiToInvIdx.get(low);
            if (idx !== undefined) targetInvIndices.add(idx);
          });
          if (targetInvIndices.size === 0 && unsoldImeiLowSet.size > 0 && !isUsedCategory(purchaseItem.category)) {
            const mIdx = findPurchaseInventoryMatchIndex(workingInventory, purchaseItem);
            if (mIdx >= 0) targetInvIndices.add(mIdx);
          }
        } else if (!isUsedCategory(purchaseItem.category)) {
          const mIdx = findPurchaseInventoryMatchIndex(workingInventory, purchaseItem);
          if (mIdx >= 0) targetInvIndices.add(mIdx);
        }

        targetInvIndices.forEach(invIdx => {
          const curInv = workingInventory[invIdx];
          if (!curInv) return;
          const healed = healInventoryPricesFromPurchase(
            curInv,
            pSale,
            pWholesale,
            purchaseItem,
            unsoldImeiLowSet
          );
          if (healed) {
            workingInventory[invIdx] = healed;
            changedItemsMap.set(healed.id, healed);
            healedIdsInPass3.add(healed.id);
          }
        });
      }
    }

    // Internal single-variant <-> top-level consistency sync (for manual or single-variant stock)
    workingInventory = workingInventory.map(inv => {
      if (inv.status === 'ARCHIVED' || !inv.variants || inv.variants.length !== 1) return inv;
      const v0 = inv.variants[0];
      const topS = Number(inv.salePrice) || 0;
      const vS = Number(v0.salePrice) || 0;
      const topW = Number(inv.wholesalePrice) || 0;
      const vW = Number(v0.wholesalePrice) || 0;
      if (
        (topS > 0 && vS <= 0) ||
        (vS > 0 && topS <= 0) ||
        (topW > 0 && vW <= 0) ||
        (vW > 0 && topW <= 0)
      ) {
        const syncedInv: InventoryItem = {
          ...inv,
          salePrice: topS > 0 ? topS : vS,
          wholesalePrice: topW > 0 ? topW : vW > 0 ? vW : inv.wholesalePrice,
          variants: [
            {
              ...v0,
              salePrice: vS > 0 ? vS : topS,
              wholesalePrice: vW > 0 ? vW : topW > 0 ? topW : v0.wholesalePrice,
              autoSalePrice: vS > 0 ? v0.autoSalePrice : false,
              autoWholesalePrice: vW > 0 ? v0.autoWholesalePrice : false,
            },
          ],
          updatedAt: now,
        };
        changedItemsMap.set(syncedInv.id, syncedInv);
        healedIdsInPass3.add(syncedInv.id);
        return syncedInv;
      }
      return inv;
    });

    healedPriceCount = healedIdsInPass3.size;

    imeiRegGroups.forEach(group => {
      nextImeiRecords = recordImeisAvailable({
        items: group.entries,
        existingImeiRecords: nextImeiRecords,
        purchaseBillNo: group.billNo,
        purchaseParty: group.partyName,
      });
    });

    const changedImeis = diffChangedImeiRecords(sourceData.imeiRecords || [], nextImeiRecords);
    const changedItems = Array.from(changedItemsMap.values());
    const hasChanges = changedItems.length > 0 || changedImeis.length > 0 || tombstonesChanged;

    if (!hasChanges) {
      return {
        changed: false,
        nextData: sourceData,
        changedItems: [],
        changedImeis: [],
        recoveredUnits: 0,
        activatedCount: 0,
        cleanedSoldUnits: 0,
        healedPriceCount: 0,
        tombstonesChanged: false,
      };
    }

    return {
      changed: true,
      nextData: {
        ...sourceData,
        lastModified: now,
        inventory: workingInventory,
        imeiRecords: nextImeiRecords,
        deletedIds: nextDeletedIds,
        deletedInventoryIds: nextDeletedInventoryIds,
      },
      changedItems,
      changedImeis,
      recoveredUnits,
      activatedCount,
      cleanedSoldUnits,
      healedPriceCount,
      tombstonesChanged,
    };
  };

  const rollbackPurchaseItemFromInventory = (
    list: InventoryItem[],
    oldItem: PurchaseItem,
    now: string
  ): { nextList: InventoryItem[]; changedItem?: InventoryItem; oldItemImeis: string[] } => {
    const norm = (s?: string) => (s || '').trim().toLowerCase();
    const oldItemImeis = Array.from(
      new Set([
        ...(oldItem.imeis || []),
        ...(oldItem.imei ? oldItem.imei.split(',') : []),
      ].map(s => s.trim()).filter(Boolean))
    );

    let matchIndex = -1;
    if (oldItemImeis.length > 0) {
      const oldImeiSet = new Set(oldItemImeis.map(i => i.toLowerCase()));
      matchIndex = list.findIndex(inv => extractItemImeis(inv).some(im => oldImeiSet.has(im.toLowerCase())));
    }
    if (matchIndex < 0) {
      matchIndex = findPurchaseInventoryMatchIndex(list, oldItem);
    }
    if (matchIndex < 0 && isUsedCategory(oldItem.category)) {
      matchIndex = list.findIndex(
        inv =>
          norm(inv.name) === norm(oldItem.name) &&
          norm(inv.category) === norm(oldItem.category) &&
          Number(inv.costPrice || 0) === Number(oldItem.costPrice || 0) &&
          Number(inv.salePrice || 0) === Number(oldItem.salePrice || 0)
      );
    }
    if (matchIndex < 0) {
      return { nextList: list, oldItemImeis };
    }

    const existing = list[matchIndex];
    const existingImeis = Array.from(
      new Set([
        ...(existing.imeis || []),
        ...(existing.imei ? existing.imei.split(',') : []),
      ].map(s => s.trim()).filter(Boolean))
    );
    const remainingImeis = existingImeis.filter(
      im => !oldItemImeis.some(oIm => oIm.toLowerCase() === im.toLowerCase())
    );

    let updatedVariants = existing.variants ? [...existing.variants] : undefined;
    if (updatedVariants && updatedVariants.length > 0) {
      let targetVIdx = -1;

      if (oldItemImeis.length > 0) {
        targetVIdx = updatedVariants.findIndex(v =>
          (v.imeis || []).some(im => oldItemImeis.some(oIm => oIm.toLowerCase() === im.trim().toLowerCase()))
        );
      }

      if (targetVIdx < 0) {
        targetVIdx = updatedVariants.findIndex(v => {
          const specsMatch =
            norm(v.ram) === norm(oldItem.ram) &&
            norm(v.storage) === norm(oldItem.storage) &&
            norm(v.color) === norm(oldItem.color);
          const vCost = v.costPrice !== '' && v.costPrice !== undefined ? Number(v.costPrice) : existing.costPrice;
          const vSale = v.salePrice !== '' && v.salePrice !== undefined ? Number(v.salePrice) : existing.salePrice;
          const costMatch = (Number(oldItem.costPrice) || 0) === 0 || Number(vCost) === Number(oldItem.costPrice);
          const saleMatch = !oldItem.salePrice || Math.round(Number(vSale)) === Math.round(Number(oldItem.salePrice));
          const noteMatch = norm(v.note) === norm(oldItem.note);
          return specsMatch && costMatch && saleMatch && noteMatch;
        });
      }

      if (targetVIdx < 0) {
        targetVIdx = updatedVariants.findIndex(
          v =>
            norm(v.ram) === norm(oldItem.ram) &&
            norm(v.storage) === norm(oldItem.storage) &&
            norm(v.color) === norm(oldItem.color)
        );
      }

      if (targetVIdx >= 0) {
        const tv = updatedVariants[targetVIdx];
        const remainingVImeis = (tv.imeis || []).filter(
          im => !oldItemImeis.some(oIm => oIm.toLowerCase() === im.trim().toLowerCase())
        );
        const newVQty = Math.max(0, (Number(tv.qty) || 0) - oldItem.qty);
        updatedVariants[targetVIdx] = { ...tv, qty: newVQty, imeis: remainingVImeis };
      }

      updatedVariants = updatedVariants.filter(v => (Number(v.qty) || 0) > 0 || (v.imeis && v.imeis.length > 0));
    }

    const rolledBackItem: InventoryItem = {
      ...existing,
      qty: Math.max(0, existing.qty - oldItem.qty),
      variants: updatedVariants && updatedVariants.length > 0 ? updatedVariants : undefined,
      imei: remainingImeis[0] || undefined,
      imeis: remainingImeis.length > 0 ? remainingImeis : undefined,
      updatedAt: now,
    };

    const nextList = [...list];
    nextList[matchIndex] = rolledBackItem;
    return { nextList, changedItem: rolledBackItem, oldItemImeis };
  };

  // Purchases Handlers
  const handleSavePurchase = (
    purchaseData: Omit<SupplierPurchase, 'id'>,
    autoAddToInventory: boolean
  ) => {
    const baseData = dataRef.current;
    const activeRole = baseData.currentRole || 'admin';
    if (!hasPermission(activeRole, 'canManagePurchases', baseData.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Stock inward entry is not permitted for your role', 'error');
      return;
    }

    const hideSupplierSettlement = !hasPermission(
      activeRole,
      'canSettleSupplierPayments',
      baseData.settings?.salesmanPermissions
    );
    const now = new Date().toISOString();
    const newPurchaseId = generateEntityId('PUR');
    const newPurchase: SupplierPurchase = {
      ...purchaseData,
      id: newPurchaseId,
      partyPhone: purchaseData.partyPhone?.trim() || undefined,
      paidAmount: hideSupplierSettlement ? 0 : purchaseData.paidAmount,
      balanceDue: hideSupplierSettlement ? purchaseData.totalAmount : purchaseData.balanceDue,
      paymentMethod: hideSupplierSettlement ? 'Credit' : purchaseData.paymentMethod,
      createdByRole: purchaseData.createdByRole || activeRole,
      createdByUserId: purchaseData.createdByUserId || baseData.currentUser?.id,
      createdByName: purchaseData.createdByName || baseData.currentUser?.name,
      salesmanEditCount: purchaseData.salesmanEditCount ?? 0,
      updatedAt: now,
    };

    let updatedInventory = [...(baseData.inventory || [])];
    const itemsToRegisterImeis: { id: string; name: string; category?: string; imei?: string; imeis?: string[] }[] = [];
    const changedMap = new Map<string, InventoryItem>();
    const defaultCat = baseData.categories?.[0] || 'Android Mobile';

    if (autoAddToInventory) {
      const reconciledNonImeiSet = readReconciledNonImeiSet(DEFAULT_STORE_ID);
      let nonImeiMutated = false;
      newPurchase.items.forEach((purchaseItem, idx) => {
        const res = applyPurchaseItemToInventory(updatedInventory, purchaseItem, now, defaultCat);
        updatedInventory = res.nextList;
        changedMap.set(res.changedItem.id, res.changedItem);
        itemsToRegisterImeis.push(res.imeiEntry);
        if (extractItemImeis(purchaseItem).length === 0) {
          reconciledNonImeiSet.add(`${newPurchase.id}::${idx}`);
          nonImeiMutated = true;
        }
      });
      if (nonImeiMutated) {
        writeReconciledNonImeiSet(DEFAULT_STORE_ID, reconciledNonImeiSet);
      }
    }

    const affectedInventoryItems = Array.from(changedMap.values());
    let nextDeletedIds = baseData.deletedIds;
    let nextDeletedInventoryIds = baseData.deletedInventoryIds;
    let tombstonesRemoved = false;
    for (const invItem of affectedInventoryItems) {
      const tombRes = removeTombstoneFromMap(nextDeletedIds, 'inventory', invItem.id, nextDeletedInventoryIds);
      if (tombRes.deletedIds !== nextDeletedIds || tombRes.deletedInventoryIds !== nextDeletedInventoryIds) {
        nextDeletedIds = tombRes.deletedIds;
        nextDeletedInventoryIds = tombRes.deletedInventoryIds;
        tombstonesRemoved = true;
      }
    }

    const newLedgerEntries = newPurchase.items.map(item => ({
      id: generateEntityId('PL'),
      date: newPurchase.date,
      updatedAt: now,
      itemTitle: `${item.name} (${newPurchase.partyName})`,
      qty: item.qty,
      costPrice: item.costPrice,
      total: item.costPrice * item.qty,
    }));

    const syncedImeis = recordImeisAvailable({
      items: itemsToRegisterImeis,
      existingImeiRecords: baseData.imeiRecords || [],
      purchaseBillNo: newPurchase.billNo,
      purchaseParty: newPurchase.partyName,
    });

    setData(prev => ({
      ...prev,
      lastModified: now,
      inventory: updatedInventory,
      supplierPurchases: [newPurchase, ...(prev.supplierPurchases || [])],
      purchasesLedger: [...newLedgerEntries, ...(prev.purchasesLedger || [])],
      imeiRecords: syncedImeis,
      deletedIds: nextDeletedIds,
      deletedInventoryIds: nextDeletedInventoryIds,
    }));

    logActivity(
      'Purchase',
      `Stock Inward: ${newPurchase.partyName} (Bill #${newPurchase.billNo})`,
      `Total: ${baseData.settings.currency} ${newPurchase.totalAmount.toLocaleString()} | Paid: ${baseData.settings.currency} ${newPurchase.paidAmount.toLocaleString()} | Items: ${newPurchase.items.length}`,
      'create',
      newPurchase.id
    );

    showToast(
      hideSupplierSettlement
        ? `Stock inward #${newPurchase.billNo} saved!`
        : `Purchase bill #${newPurchase.billNo} registered!`,
      'success'
    );

    // Immediately persist to dedicated Firestore subcollections ONLY (single source of truth)
    if (autoAddToInventory && affectedInventoryItems.length > 0) {
      affectedInventoryItems.forEach(item => {
        saveInventoryItemToFirestore(item, DEFAULT_STORE_ID).catch(() => {});
      });
      if (tombstonesRemoved) {
        saveRootConfigToFirestore({
          deletedIds: nextDeletedIds,
          deletedInventoryIds: nextDeletedInventoryIds,
        }, DEFAULT_STORE_ID).catch(() => {});
      }
    }
    savePurchaseToFirestore(newPurchase, DEFAULT_STORE_ID).catch(() => {});
    savePurchasesLedgerBatchToFirestore(newLedgerEntries, DEFAULT_STORE_ID).catch(() => {});
    const changedSaveImeis = diffChangedImeiRecords(baseData.imeiRecords || [], syncedImeis);
    if (changedSaveImeis.length > 0) {
      saveImeiRecordsBatchToFirestore(changedSaveImeis, DEFAULT_STORE_ID).catch(() => {});
    }
  };

  const handleUpdatePurchase = (
    purchaseId: string,
    updatedPurchaseData: Omit<SupplierPurchase, 'id'>,
    autoAddToInventory: boolean
  ) => {
    const baseData = dataRef.current;
    const activeRole = baseData.currentRole || 'admin';
    if (!hasPermission(activeRole, 'canManagePurchases', baseData.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Updating stock inward entries is not permitted for your role', 'error');
      return;
    }

    const oldPurchase = (baseData.supplierPurchases || []).find(p => p.id === purchaseId);
    if (!oldPurchase) return;

    const canEditMultiple = hasPermission(
      activeRole,
      'canEditPurchaseMultipleTimes',
      baseData.settings?.salesmanPermissions
    );
    const canSettleSupplier = hasPermission(
      activeRole,
      'canSettleSupplierPayments',
      baseData.settings?.salesmanPermissions
    );
    const isLimitedSingleEdit = activeRole === 'salesman' && !canEditMultiple;
    if (isLimitedSingleEdit) {
      const isOwnEntry =
        oldPurchase.createdByRole === 'salesman' &&
        (!oldPurchase.createdByUserId || !baseData.currentUser?.id || oldPurchase.createdByUserId === baseData.currentUser.id);
      if (!isOwnEntry) {
        showToast('You can only edit stock-inward entries that you created.', 'error');
        return;
      }
      if ((oldPurchase.salesmanEditCount || 0) >= 1) {
        showToast('Edit limit reached: You can only edit a stock-inward entry once.', 'error');
        return;
      }
    }

    const now = new Date().toISOString();
    const preservedPaidAmount = !canSettleSupplier ? (oldPurchase.paidAmount || 0) : updatedPurchaseData.paidAmount;
    const preservedBalanceDue = !canSettleSupplier
      ? Math.max(0, updatedPurchaseData.totalAmount - preservedPaidAmount)
      : updatedPurchaseData.balanceDue;
    const updatedPurchase: SupplierPurchase = {
      ...updatedPurchaseData,
      id: purchaseId,
      partyPhone: updatedPurchaseData.partyPhone?.trim() || undefined,
      paidAmount: preservedPaidAmount,
      balanceDue: preservedBalanceDue,
      paymentMethod: !canSettleSupplier ? oldPurchase.paymentMethod : updatedPurchaseData.paymentMethod,
      status: oldPurchase.status,
      createdByRole: oldPurchase.createdByRole || activeRole,
      createdByUserId: oldPurchase.createdByUserId || baseData.currentUser?.id,
      createdByName: oldPurchase.createdByName || baseData.currentUser?.name,
      salesmanEditCount: isLimitedSingleEdit ? (oldPurchase.salesmanEditCount || 0) + 1 : (oldPurchase.salesmanEditCount || 0),
      updatedAt: now,
    };

    const changedInventoryMap = new Map<string, InventoryItem>();
    const preRepair = repairSoldImeiConsistency({
      inventory: baseData.inventory || [],
      imeiRecords: baseData.imeiRecords || [],
      sales: baseData.sales || [],
      salesReturns: baseData.salesReturns || [],
      supplierPurchases: baseData.supplierPurchases || [],
      now,
    });
    preRepair.changedItems.forEach(ci => changedInventoryMap.set(ci.id, ci));
    let updatedInventory = [...preRepair.inventory];
    const unsoldOldImeisAll: string[] = [];
    const soldImeiSet = new Set<string>(preRepair.activeSoldMap.keys());

    // Match new items 1-to-1 with old items by ID -> shared IMEI -> normalized specs/name (not fragile array index)
    const normMatch = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const matchedOldIdxForNewIdx = new Map<number, number>();
    const usedOldIndices = new Set<number>();

    // Pass A: Match by preserved PurchaseItem.id
    updatedPurchase.items.forEach((newItem, newIdx) => {
      if (!newItem.id) return;
      const oldIdx = oldPurchase.items.findIndex((o, oi) => !usedOldIndices.has(oi) && o.id === newItem.id);
      if (oldIdx >= 0) {
        matchedOldIdxForNewIdx.set(newIdx, oldIdx);
        usedOldIndices.add(oldIdx);
      }
    });
    // Pass B: Match by shared IMEI
    updatedPurchase.items.forEach((newItem, newIdx) => {
      if (matchedOldIdxForNewIdx.has(newIdx)) return;
      const nSet = new Set(extractItemImeis(newItem).map(i => i.toLowerCase()));
      if (nSet.size === 0) return;
      const oldIdx = oldPurchase.items.findIndex(
        (o, oi) => !usedOldIndices.has(oi) && extractItemImeis(o).some(im => nSet.has(im.toLowerCase()))
      );
      if (oldIdx >= 0) {
        matchedOldIdxForNewIdx.set(newIdx, oldIdx);
        usedOldIndices.add(oldIdx);
      }
    });
    // Pass C: Match by normalized exact name + category + specs + barcode
    updatedPurchase.items.forEach((newItem, newIdx) => {
      if (matchedOldIdxForNewIdx.has(newIdx)) return;
      const oldIdx = oldPurchase.items.findIndex(
        (o, oi) =>
          !usedOldIndices.has(oi) &&
          normMatch(o.name) === normMatch(newItem.name) &&
          normMatch(o.category) === normMatch(newItem.category) &&
          normMatch(o.barcode) === normMatch(newItem.barcode) &&
          normMatch(o.ram) === normMatch(newItem.ram) &&
          normMatch(o.storage) === normMatch(newItem.storage) &&
          normMatch(o.color) === normMatch(newItem.color)
      );
      if (oldIdx >= 0) {
        matchedOldIdxForNewIdx.set(newIdx, oldIdx);
        usedOldIndices.add(oldIdx);
      }
    });
    // Pass D: Loose match by normalized name + category
    updatedPurchase.items.forEach((newItem, newIdx) => {
      if (matchedOldIdxForNewIdx.has(newIdx)) return;
      const oldIdx = oldPurchase.items.findIndex(
        (o, oi) =>
          !usedOldIndices.has(oi) &&
          normMatch(o.name) === normMatch(newItem.name) &&
          normMatch(o.category) === normMatch(newItem.category)
      );
      if (oldIdx >= 0) {
        matchedOldIdxForNewIdx.set(newIdx, oldIdx);
        usedOldIndices.add(oldIdx);
      }
    });

    const normImeisSorted = (it: PurchaseItem) =>
      extractItemImeis(it).map(x => x.trim().toLowerCase()).sort().join('|');
    const arePurchaseLinesEquivalent = (a: PurchaseItem, b: PurchaseItem): boolean =>
      normMatch(a.name) === normMatch(b.name) &&
      normMatch(a.category) === normMatch(b.category) &&
      (Number(a.qty) || 0) === (Number(b.qty) || 0) &&
      (Number(a.costPrice) || 0) === (Number(b.costPrice) || 0) &&
      (Number(a.salePrice) || 0) === (Number(b.salePrice) || 0) &&
      (Number(a.wholesalePrice) || 0) === (Number(b.wholesalePrice) || 0) &&
      normMatch(a.ram) === normMatch(b.ram) &&
      normMatch(a.storage) === normMatch(b.storage) &&
      normMatch(a.color) === normMatch(b.color) &&
      normMatch(a.barcode) === normMatch(b.barcode) &&
      normMatch(a.note) === normMatch(b.note) &&
      normImeisSorted(a) === normImeisSorted(b);

    const unchangedMatchedOldIndices = new Set<number>();
    const unchangedMatchedNewIndices = new Set<number>();
    if (autoAddToInventory) {
      matchedOldIdxForNewIdx.forEach((oldIdx, newIdx) => {
        if (arePurchaseLinesEquivalent(oldPurchase.items[oldIdx], updatedPurchase.items[newIdx])) {
          unchangedMatchedOldIndices.add(oldIdx);
          unchangedMatchedNewIndices.add(newIdx);
        }
      });
    }

    const soldDeductionByOldIdx = new Map<number, number>();
    const matchedUsedInvIdByOldIdx = new Map<number, string>();

    const findOldItemInventoryIdx = (list: InventoryItem[], targetItem: PurchaseItem): number => {
      const targetImeis = extractItemImeis(targetItem);
      if (targetImeis.length > 0) {
        const imSet = new Set(targetImeis.map(i => i.toLowerCase()));
        const byIm = list.findIndex(inv => extractItemImeis(inv).some(im => imSet.has(im.toLowerCase())));
        if (byIm >= 0) return byIm;
      }
      const standardIdx = findPurchaseInventoryMatchIndex(list, targetItem);
      if (standardIdx >= 0) return standardIdx;
      if (isUsedCategory(targetItem.category)) {
        return list.findIndex(
          inv =>
            normMatch(inv.name) === normMatch(targetItem.name) &&
            normMatch(inv.category) === normMatch(targetItem.category) &&
            Number(inv.costPrice || 0) === Number(targetItem.costPrice || 0) &&
            Number(inv.salePrice || 0) === Number(targetItem.salePrice || 0)
        );
      }
      return -1;
    };

    // 1. Roll back ONLY changed or removed unsold purchase units & IMEIs from inventory (variant-aware)
    oldPurchase.items.forEach((oldItem, oldIdx) => {
      if (unchangedMatchedOldIndices.has(oldIdx)) return;

      const oldImeis = extractItemImeis(oldItem);
      const preMatchIdx = findOldItemInventoryIdx(updatedInventory, oldItem);
      if (preMatchIdx >= 0 && isUsedCategory(oldItem.category)) {
        matchedUsedInvIdByOldIdx.set(oldIdx, updatedInventory[preMatchIdx].id);
      }
      const availInInv = preMatchIdx >= 0 ? Math.max(0, Number(updatedInventory[preMatchIdx].qty) || 0) : 0;

      if (oldImeis.length > 0) {
        const soldOld = oldImeis.filter(im => soldImeiSet.has(im.toLowerCase()));
        const unsoldOld = oldImeis.filter(im => !soldImeiSet.has(im.toLowerCase()));
        const soldByImeiCount = soldOld.length;
        const theoreticalUnsoldQty = Math.max(0, (Number(oldItem.qty) || 0) - soldByImeiCount);
        const actualRollbackQty = Math.min(theoreticalUnsoldQty, availInInv);
        const extraMissingNonImeiUnits = Math.max(0, theoreticalUnsoldQty - actualRollbackQty);
        soldDeductionByOldIdx.set(oldIdx, soldByImeiCount + extraMissingNonImeiUnits);
        unsoldOldImeisAll.push(...unsoldOld);

        if (actualRollbackQty > 0 || unsoldOld.length > 0) {
          const rb = rollbackPurchaseItemFromInventory(
            updatedInventory,
            {
              ...oldItem,
              qty: actualRollbackQty,
              imeis: unsoldOld.length > 0 ? unsoldOld : undefined,
              imei: unsoldOld.length > 0 ? unsoldOld.join(', ') : undefined,
            },
            now
          );
          updatedInventory = rb.nextList;
          if (rb.changedItem) {
            changedInventoryMap.set(rb.changedItem.id, rb.changedItem);
          }
        }
      } else {
        const actualRollbackQty = Math.min(Number(oldItem.qty) || 0, availInInv);
        const missingSoldQty = Math.max(0, (Number(oldItem.qty) || 0) - actualRollbackQty);
        soldDeductionByOldIdx.set(oldIdx, missingSoldQty);

        if (actualRollbackQty > 0) {
          const rb = rollbackPurchaseItemFromInventory(
            updatedInventory,
            { ...oldItem, qty: actualRollbackQty },
            now
          );
          updatedInventory = rb.nextList;
          if (rb.changedItem) {
            changedInventoryMap.set(rb.changedItem.id, rb.changedItem);
          }
        }
      }
    });

    // Only remove IMEIs from imeiRecords that were actually removed from this bill
    const allUnsoldNewImeiSet = new Set<string>();
    updatedPurchase.items.forEach(pItem => {
      extractItemImeis(pItem).forEach(im => {
        const low = im.toLowerCase();
        if (!soldImeiSet.has(low)) allUnsoldNewImeiSet.add(low);
      });
    });
    const reallyRemovedImeis = unsoldOldImeisAll.filter(im => !allUnsoldNewImeiSet.has(im.toLowerCase()));

    const nextImeiRecords = recordImeisReversed({
      purchaseBillNo: oldPurchase.billNo,
      reversedImeis: reallyRemovedImeis,
      existingImeiRecords: preRepair.imeiRecords,
      preserveSoldRecords: true,
      activeSoldImeiSet: soldImeiSet,
      onlyRemoveReversedImeis: autoAddToInventory,
    });

    const itemsToRegisterImeis: { id: string; name: string; category?: string; imei?: string; imeis?: string[] }[] = [];
    const defaultCat = baseData.categories?.[0] || 'Android Mobile';
    const billHeaderChanged =
      (oldPurchase.billNo || '') !== (updatedPurchase.billNo || '') ||
      (oldPurchase.partyName || '') !== (updatedPurchase.partyName || '');

    if (autoAddToInventory) {
      const reconciledNonImeiSet = readReconciledNonImeiSet(DEFAULT_STORE_ID);
      let nonImeiMutated = false;
      updatedPurchase.items.forEach((purchaseItem, idx) => {
        const pImeis = extractItemImeis(purchaseItem);
        const unsoldNewImeis = pImeis.filter(im => !soldImeiSet.has(im.toLowerCase()));

        if (unchangedMatchedNewIndices.has(idx)) {
          const existingIdx = findOldItemInventoryIdx(updatedInventory, purchaseItem);
          if (existingIdx >= 0) {
            const existingInv = updatedInventory[existingIdx];
            const pSale = Number(purchaseItem.salePrice) > 0 ? Number(purchaseItem.salePrice) : 0;
            const pWs =
              purchaseItem.wholesalePrice !== undefined && Number(purchaseItem.wholesalePrice) > 0
                ? Number(purchaseItem.wholesalePrice)
                : 0;

            // Even on an unchanged bill row, heal Inventory if it still has <= 0 sale/wholesale price while this bill has > 0
            if ((pSale > 0 || pWs > 0) && existingInv.status !== 'ARCHIVED') {
              const normSp = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, '');
              const pRam = normSp(purchaseItem.ram);
              const pSto = normSp(purchaseItem.storage);
              const pCol = normSp(purchaseItem.color);
              const unsoldLowSet = new Set(unsoldNewImeis.map(i => i.toLowerCase()));
              let invPriceMutated = false;
              let nextVariants = existingInv.variants;

              if (existingInv.variants && existingInv.variants.length > 0) {
                const anyVarHasImei =
                  unsoldLowSet.size > 0 &&
                  existingInv.variants.some(v =>
                    (v.imeis || []).some(im => unsoldLowSet.has(im.trim().toLowerCase()))
                  );
                const hasColorMatch =
                  Boolean(pCol) &&
                  existingInv.variants.some(
                    v =>
                      (!pRam || !normSp(v.ram) || normSp(v.ram) === pRam) &&
                      (!pSto || !normSp(v.storage) || normSp(v.storage) === pSto) &&
                      normSp(v.color) === pCol
                  );
                nextVariants = existingInv.variants.map(v => {
                  const vImeiMatch =
                    unsoldLowSet.size > 0 &&
                    (v.imeis || []).some(im => unsoldLowSet.has(im.trim().toLowerCase()));
                  const vSpecMatch =
                    !isUsedCategory(purchaseItem.category || existingInv.category) &&
                    ((!pRam && !pSto) ||
                      (!normSp(v.ram) && !normSp(v.storage)) ||
                      (normSp(v.ram) === pRam && normSp(v.storage) === pSto)) &&
                    (!hasColorMatch || !pCol || !normSp(v.color) || normSp(v.color) === pCol);
                  const matched = anyVarHasImei
                    ? vImeiMatch
                    : existingInv.variants!.length === 1 || vSpecMatch;
                  if (!matched) return v;
                  const healSale = pSale > 0 && !(Number(v.salePrice) > 0);
                  const healWs = pWs > 0 && !(Number(v.wholesalePrice) > 0);
                  if (!healSale && !healWs) return v;
                  invPriceMutated = true;
                  return {
                    ...v,
                    salePrice: healSale ? pSale : v.salePrice,
                    wholesalePrice: healWs ? pWs : v.wholesalePrice,
                    autoSalePrice: healSale ? false : v.autoSalePrice,
                    autoWholesalePrice: healWs ? false : v.autoWholesalePrice,
                  };
                });
              }

              const healTopSale = pSale > 0 && !(Number(existingInv.salePrice) > 0);
              const healTopWs = pWs > 0 && !(Number(existingInv.wholesalePrice) > 0);
              if (invPriceMutated || healTopSale || healTopWs) {
                const healedInv: InventoryItem = {
                  ...existingInv,
                  salePrice: healTopSale ? pSale : existingInv.salePrice,
                  wholesalePrice: healTopWs ? pWs : existingInv.wholesalePrice,
                  variants: nextVariants,
                  updatedAt: now,
                };
                updatedInventory = updatedInventory.map((inv, invI) =>
                  invI === existingIdx ? healedInv : inv
                );
                changedInventoryMap.set(healedInv.id, healedInv);
              }
            }

            if (billHeaderChanged && unsoldNewImeis.length > 0) {
              itemsToRegisterImeis.push({
                id: existingInv.id,
                name: existingInv.name,
                category: existingInv.category,
                imeis: unsoldNewImeis,
              });
            }
          }
          return;
        }

        const matchedOldIdx = matchedOldIdxForNewIdx.get(idx);
        const soldImeisInNewCount = pImeis.length - unsoldNewImeis.length;
        const soldFromMatchedOld = matchedOldIdx !== undefined ? soldDeductionByOldIdx.get(matchedOldIdx) || 0 : 0;
        const soldCountInLine =
          pImeis.length > 0
            ? Math.max(soldImeisInNewCount, soldFromMatchedOld)
            : soldFromMatchedOld;
        const reapplyQty = Math.max(0, (Number(purchaseItem.qty) || 0) - soldCountInLine);

        if (reapplyQty > 0 || unsoldNewImeis.length > 0) {
          // For Used Mobiles edited in-place: update the existing matched Used Mobile card rather than spawning a duplicate
          const existingUsedId = matchedOldIdx !== undefined ? matchedUsedInvIdByOldIdx.get(matchedOldIdx) : undefined;
          const existingUsedIdx =
            existingUsedId && isUsedCategory(purchaseItem.category)
              ? updatedInventory.findIndex(inv => inv.id === existingUsedId)
              : -1;

          if (existingUsedIdx >= 0) {
            const prevUsed = updatedInventory[existingUsedIdx];
            const pSale = purchaseItem.salePrice && Number(purchaseItem.salePrice) > 0 ? Number(purchaseItem.salePrice) : prevUsed.salePrice;
            const pWhs = purchaseItem.wholesalePrice !== undefined && Number(purchaseItem.wholesalePrice) > 0 ? Number(purchaseItem.wholesalePrice) : prevUsed.wholesalePrice;
            const pCost = Number(purchaseItem.costPrice) || prevUsed.costPrice;
            const pNote = (purchaseItem.note || '').trim() || prevUsed.note;
            const mergedQty = Math.max(0, Number(prevUsed.qty) || 0) + reapplyQty;
            const updatedUsedItem: InventoryItem = {
              ...prevUsed,
              name: purchaseItem.name,
              category: purchaseItem.category || prevUsed.category,
              costPrice: pCost,
              salePrice: pSale,
              wholesalePrice: pWhs,
              qty: mergedQty,
              ram: purchaseItem.ram || prevUsed.ram,
              storage: purchaseItem.storage || prevUsed.storage,
              color: purchaseItem.color || prevUsed.color,
              note: pNote,
              barcode: purchaseItem.barcode || prevUsed.barcode,
              imei: unsoldNewImeis[0] || undefined,
              imeis: unsoldNewImeis.length > 0 ? unsoldNewImeis : undefined,
              variants:
                purchaseItem.ram || purchaseItem.storage || purchaseItem.color || unsoldNewImeis.length > 0
                  ? [
                      {
                        id: prevUsed.variants?.[0]?.id || generateEntityId('VAR'),
                        ram: purchaseItem.ram || '',
                        storage: purchaseItem.storage || '',
                        color: purchaseItem.color || '',
                        costPrice: pCost,
                        salePrice: pSale,
                        wholesalePrice: pWhs,
                        qty: mergedQty,
                        imeis: unsoldNewImeis,
                        note: pNote,
                      },
                    ]
                  : undefined,
              status: mergedQty > 0 ? 'ACTIVE' : prevUsed.status || 'ACTIVE',
              updatedAt: now,
            };
            updatedInventory = updatedInventory.map((inv, invI) => (invI === existingUsedIdx ? updatedUsedItem : inv));
            changedInventoryMap.set(updatedUsedItem.id, updatedUsedItem);
            itemsToRegisterImeis.push({
              id: updatedUsedItem.id,
              name: updatedUsedItem.name,
              category: updatedUsedItem.category,
              imeis: unsoldNewImeis,
            });
          } else {
            const res = applyPurchaseItemToInventory(
              updatedInventory,
              {
                ...purchaseItem,
                qty: reapplyQty,
                imeis: unsoldNewImeis.length > 0 ? unsoldNewImeis : undefined,
                imei: unsoldNewImeis.length > 0 ? unsoldNewImeis.join(', ') : undefined,
              },
              now,
              defaultCat
            );
            updatedInventory = res.nextList;
            changedInventoryMap.set(res.changedItem.id, res.changedItem);
            itemsToRegisterImeis.push(res.imeiEntry);
          }

          if (pImeis.length === 0) {
            if (purchaseItem.id) reconciledNonImeiSet.add(`${updatedPurchase.id}::id:${purchaseItem.id}`);
            reconciledNonImeiSet.add(`${updatedPurchase.id}::${idx}`);
            nonImeiMutated = true;
          }
        }
      });
      if (nonImeiMutated) {
        writeReconciledNonImeiSet(DEFAULT_STORE_ID, reconciledNonImeiSet);
      }
    }

    const changedInventoryItems = Array.from(changedInventoryMap.values());
    let nextDeletedIds = baseData.deletedIds;
    let nextDeletedInventoryIds = baseData.deletedInventoryIds;
    let tombstonesRemoved = false;
    if (autoAddToInventory) {
      for (const invItem of changedInventoryItems) {
        if ((Number(invItem.qty) || 0) <= 0) continue;
        const tombRes = removeTombstoneFromMap(nextDeletedIds, 'inventory', invItem.id, nextDeletedInventoryIds);
        if (tombRes.deletedIds !== nextDeletedIds || tombRes.deletedInventoryIds !== nextDeletedInventoryIds) {
          nextDeletedIds = tombRes.deletedIds;
          nextDeletedInventoryIds = tombRes.deletedInventoryIds;
          tombstonesRemoved = true;
        }
      }
    }

    const syncedImeis = recordImeisAvailable({
      items: itemsToRegisterImeis,
      existingImeiRecords: nextImeiRecords,
      purchaseBillNo: updatedPurchase.billNo,
      purchaseParty: updatedPurchase.partyName,
    });

    // Preserve existing purchasesLedger entries (and IDs) for unchanged items; only write changed/new ledger lines
    const baseLedger = baseData.purchasesLedger || [];
    const consumedLedgerIds = new Set<string>();
    const matchedLedgerByOldIdx = new Map<number, (typeof baseLedger)[number]>();
    oldPurchase.items.forEach((oldIt, oldIdx) => {
      const sig = `${oldPurchase.date}|${oldIt.name} (${oldPurchase.partyName})|${oldIt.qty}|${oldIt.costPrice}`;
      const match = baseLedger.find(
        entry =>
          !consumedLedgerIds.has(entry.id) &&
          `${entry.date}|${entry.itemTitle}|${entry.qty}|${entry.costPrice}` === sig
      );
      if (match) {
        consumedLedgerIds.add(match.id);
        matchedLedgerByOldIdx.set(oldIdx, match);
      }
    });

    const filteredOldLedger = baseLedger.filter(entry => !consumedLedgerIds.has(entry.id));
    const changedLedgerEntries: (typeof baseLedger)[number][] = [];
    const nextBillLedgerEntries = updatedPurchase.items.map((item, newIdx) => {
      const title = `${item.name} (${updatedPurchase.partyName})`;
      const total = item.costPrice * item.qty;
      const matchedOldIdx = matchedOldIdxForNewIdx.get(newIdx);
      const prevEntry = matchedOldIdx !== undefined ? matchedLedgerByOldIdx.get(matchedOldIdx) : undefined;

      if (
        prevEntry &&
        prevEntry.date === updatedPurchase.date &&
        prevEntry.itemTitle === title &&
        Number(prevEntry.qty) === Number(item.qty) &&
        Number(prevEntry.costPrice) === Number(item.costPrice) &&
        Number(prevEntry.total) === Number(total)
      ) {
        return prevEntry;
      }

      const nextEntry = {
        id: prevEntry?.id || generateEntityId('PL'),
        date: updatedPurchase.date,
        updatedAt: now,
        itemTitle: title,
        qty: item.qty,
        costPrice: item.costPrice,
        total,
      };
      changedLedgerEntries.push(nextEntry);
      return nextEntry;
    });

    const syncedLedger = [...nextBillLedgerEntries, ...filteredOldLedger];

    setData(prev => ({
      ...prev,
      lastModified: now,
      inventory: updatedInventory,
      supplierPurchases: (prev.supplierPurchases || []).map(p => (p.id === purchaseId ? updatedPurchase : p)),
      purchasesLedger: syncedLedger,
      imeiRecords: syncedImeis,
      deletedIds: nextDeletedIds,
      deletedInventoryIds: nextDeletedInventoryIds,
    }));

    logActivity(
      'Purchase',
      `Updated Stock Inward: ${updatedPurchase.partyName} (Bill #${updatedPurchase.billNo})`,
      `Total: ${baseData.settings.currency} ${updatedPurchase.totalAmount.toLocaleString()} | Paid: ${baseData.settings.currency} ${updatedPurchase.paidAmount.toLocaleString()} | Items: ${updatedPurchase.items.length}`,
      'update',
      updatedPurchase.id
    );

    showToast(
      isLimitedSingleEdit
        ? `Stock inward #${updatedPurchase.billNo} updated! (Single edit used)`
        : `Purchase bill #${updatedPurchase.billNo} updated & synced!`,
      'success'
    );

    changedInventoryItems.forEach(item => {
      saveInventoryItemToFirestore(item, DEFAULT_STORE_ID).catch(() => {});
    });
    if (tombstonesRemoved) {
      saveRootConfigToFirestore({
        deletedIds: nextDeletedIds,
        deletedInventoryIds: nextDeletedInventoryIds,
      }, DEFAULT_STORE_ID).catch(() => {});
    }
    savePurchaseToFirestore(updatedPurchase, DEFAULT_STORE_ID).catch(() => {});
    if (changedLedgerEntries.length > 0) {
      savePurchasesLedgerBatchToFirestore(changedLedgerEntries, DEFAULT_STORE_ID).catch(() => {});
    }
    const changedUpdateImeis = diffChangedImeiRecords(baseData.imeiRecords || [], syncedImeis);
    if (changedUpdateImeis.length > 0) {
      saveImeiRecordsBatchToFirestore(changedUpdateImeis, DEFAULT_STORE_ID).catch(() => {});
    }
  };

  const handleDeletePurchase = () => {
    showToast('Deleting completed purchase bills is strictly forbidden. Use Reverse / Cancel Purchase instead.', 'error');
  };

  const handleReversePurchase = ({
    purchaseId,
    reason,
    notes,
    reversedBy = 'Admin',
  }: {
    purchaseId: string;
    reason: string;
    notes?: string;
    reversedBy?: string;
  }) => {
    const baseData = dataRef.current;
    if (!hasPermission(baseData.currentRole || 'admin', 'canReversePurchase', baseData.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Reversing purchase bills is restricted for your role', 'error');
      return;
    }

    const purchase = (baseData.supplierPurchases || []).find(p => p.id === purchaseId);
    if (!purchase) return;

    if (purchase.status === 'REVERSED') {
      showToast('This purchase bill is already reversed', 'warning');
      return;
    }

    const revInvNow = new Date().toISOString();
    const activeSoldMap = getActiveSoldImeiMap({
      imeiRecords: baseData.imeiRecords || [],
      sales: baseData.sales || [],
      salesReturns: baseData.salesReturns || [],
    });
    const soldImeiSet = new Set<string>(activeSoldMap.keys());
    const changedInventoryMap = new Map<string, InventoryItem>();
    let updatedInventory = [...(baseData.inventory || [])];
    const unsoldPurchaseImeis: string[] = [];

    purchase.items.forEach(purchaseItem => {
      const pImeis = extractItemImeis(purchaseItem);
      const soldImeis = pImeis.filter(im => soldImeiSet.has(im.toLowerCase()));
      const unsoldImeis = pImeis.filter(im => !soldImeiSet.has(im.toLowerCase()));
      const unsoldQty = pImeis.length > 0 ? Math.max(0, purchaseItem.qty - soldImeis.length) : purchaseItem.qty;
      unsoldPurchaseImeis.push(...unsoldImeis);

      if (unsoldQty > 0 || unsoldImeis.length > 0) {
        const rb = rollbackPurchaseItemFromInventory(
          updatedInventory,
          {
            ...purchaseItem,
            qty: unsoldQty,
            imeis: unsoldImeis.length > 0 ? unsoldImeis : undefined,
            imei: unsoldImeis.length > 0 ? unsoldImeis.join(', ') : undefined,
          },
          revInvNow
        );
        updatedInventory = rb.nextList;
        if (rb.changedItem) {
          changedInventoryMap.set(rb.changedItem.id, rb.changedItem);
        }
      }
    });
    const changedInventory = Array.from(changedInventoryMap.values());

    const revNow = new Date().toISOString();
    const syncedImeis = recordImeisReversed({
      purchaseBillNo: purchase.billNo,
      reversedImeis: unsoldPurchaseImeis,
      existingImeiRecords: baseData.imeiRecords || [],
      preserveSoldRecords: true,
      activeSoldImeiSet: soldImeiSet,
    });

    const syncedLedger = (baseData.purchasesLedger || []).map(entry => {
      if (entry.itemTitle.includes(purchase.partyName) || entry.id.includes(purchase.id)) {
        return { ...entry, isReversed: true, updatedAt: revNow };
      }
      return entry;
    });

    const reversedPurchase: SupplierPurchase = {
      ...purchase,
      status: 'REVERSED' as const,
      reversedAt: revNow,
      updatedAt: revNow,
      reversedBy,
      reversalReason: reason,
      reversalNotes: notes,
    };

    setData(prev => ({
      ...prev,
      lastModified: revNow,
      inventory: updatedInventory,
      imeiRecords: syncedImeis,
      purchasesLedger: syncedLedger,
      supplierPurchases: (prev.supplierPurchases || []).map(p => (p.id === purchaseId ? reversedPurchase : p)),
    }));

    changedInventory.forEach(item => {
      saveInventoryItemToFirestore(item, DEFAULT_STORE_ID).catch(() => {});
    });
    const changedLedgerForReversal = syncedLedger.filter(e => e.updatedAt === revNow);
    savePurchaseToFirestore(reversedPurchase, DEFAULT_STORE_ID).catch(() => {});
    if (changedLedgerForReversal.length > 0) {
      savePurchasesLedgerBatchToFirestore(changedLedgerForReversal, DEFAULT_STORE_ID).catch(() => {});
    }
    const changedReverseImeis = diffChangedImeiRecords(baseData.imeiRecords || [], syncedImeis);
    if (changedReverseImeis.length > 0) {
      saveImeiRecordsBatchToFirestore(changedReverseImeis, DEFAULT_STORE_ID).catch(() => {});
    }

    logActivity(
      'Purchase',
      `Cancelled / Reversed Purchase: Bill #${purchase.billNo}`,
      `Supplier: ${purchase.partyName} | Reason: ${reason} | Stock reversed (${purchase.items.length} items) | Financial reversal: ${baseData.settings.currency} ${purchase.paidAmount.toLocaleString()} | Reversed by ${reversedBy}`,
      'reversal',
      purchase.billNo
    );

    showToast(`Purchase #${purchase.billNo} has been safely reversed. Stock restored!`, 'success');
  };

  const handleSettlePurchaseDue = ({
    purchaseId,
    paymentAmount,
    paymentMethod,
    notes,
  }: {
    purchaseId: string;
    paymentAmount: number;
    paymentMethod: string;
    notes?: string;
  }) => {
    if (!hasPermission(data.currentRole || 'admin', 'canSettleSupplierPayments', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Supplier payment settlement is restricted for your role', 'error');
      return;
    }

    if (paymentAmount <= 0) {
      showToast('Payment amount must be greater than 0', 'warning');
      return;
    }

    const purchase = (data.supplierPurchases || []).find(p => p.id === purchaseId);
    if (!purchase) return;

    if ((purchase.balanceDue || 0) <= 0) {
      showToast('This purchase bill is already fully paid', 'info');
      return;
    }

    const now = new Date().toISOString();
    const newPaidAmount = (purchase.paidAmount || 0) + paymentAmount;
    const newBalanceDue = Math.max(0, purchase.totalAmount - newPaidAmount);
    const settledPurchase: SupplierPurchase = {
      ...purchase,
      paidAmount: newPaidAmount,
      balanceDue: newBalanceDue,
      updatedAt: now,
      notes: notes ? `${purchase.notes || ''}\n[Payment ${paymentMethod}: ${data.settings.currency} ${paymentAmount.toLocaleString()} - ${notes}]`.trim() : purchase.notes,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      supplierPurchases: (prev.supplierPurchases || []).map(p => (p.id === purchaseId ? settledPurchase : p)),
    }));

    savePurchaseToFirestore(settledPurchase, DEFAULT_STORE_ID).catch(() => {});

    logActivity(
      'Purchase',
      `Supplier Payment Settled: ${purchase.partyName} (Bill #${purchase.billNo})`,
      `Paid: ${data.settings.currency} ${paymentAmount.toLocaleString()} via ${paymentMethod} | Remaining Due: ${data.settings.currency} ${newBalanceDue.toLocaleString()}`,
      'update',
      purchase.id
    );

    showToast(`Payment of ${data.settings.currency} ${paymentAmount.toLocaleString()} recorded for Bill #${purchase.billNo}!`, 'success');
  };

  // Settings & Theme
  const handleSaveSettings = (newSettings: ShopSettings) => {
    if (!hasPermission(data.currentRole || 'admin', 'canChangeSettings', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Modifying shop settings is restricted to Administrators', 'error');
      return;
    }

    const now = new Date().toISOString();
    setData(prev => ({
      ...prev,
      lastModified: now,
      settingsUpdatedAt: now,
      settings: newSettings,
    }));

    saveRootConfigToFirestore({
      settings: newSettings,
      settingsUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore settings update warning:', err);
    });

    logActivity('Settings', 'Updated Shop Settings', `Shop: ${newSettings.shopName}`, 'update');
    showToast('Shop settings saved successfully', 'success');
  };

  const handleToggleTheme = () => {
    const now = new Date().toISOString();
    const currentTheme = dataRef.current.settings?.theme || 'blue-white';
    const newTheme = currentTheme === 'dark' ? 'blue-white' : 'dark';
    const nextSettings: ShopSettings = {
      ...dataRef.current.settings,
      theme: newTheme,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      settingsUpdatedAt: now,
      settings: {
        ...prev.settings,
        theme: newTheme,
      },
    }));

    saveRootConfigToFirestore({
      settings: nextSettings,
      settingsUpdatedAt: now,
    }).catch(() => {});
  };

  const handleOpenModal = (modal: 'stock' | 'khata' | 'expense') => {
    if (modal === 'stock') {
      if (!(effectivePermissions.canAddNewProduct ?? effectivePermissions.canEditInventory)) {
        showToast('Permission Denied: Adding stock is disabled for your role', 'error');
        return;
      }
      setEditStockItem(null);
      setStockInitialCategory(undefined);
      setStockModalOpen(true);
    } else if (modal === 'khata') {
      if (!(effectivePermissions.canAddKhataCustomer ?? effectivePermissions.canManageKhata)) {
        showToast('Permission Denied: Adding Khata customers is disabled for your role', 'error');
        return;
      }
      setAddKhataModalOpen(true);
    } else if (modal === 'expense') {
      if (!effectivePermissions.canManageExpenses) {
        showToast('Permission Denied: Adding expenses is disabled for your role', 'error');
        return;
      }
      setExpenseModalOpen(true);
    }
  };

  const handleLogout = () => {
    clearCurrentSession();
    setData(prev => ({
      ...prev,
      currentUser: undefined,
      currentRole: 'admin',
    }));
    showToast('Signed out successfully', 'info');
  };

  const cartItemCount = useMemo(() => {
    return data.inventory.filter(i => i.qty > 0 && i.status !== 'ARCHIVED').length;
  }, [data.inventory]);

  if (!data.currentUser) {
    return (
      <>
        <PWAUpdateBanner />
        <AuthScreen
          existingUsers={data.users || []}
          onSyncUsers={syncedUsers => {
            setData(prev => ({
              ...prev,
              users: syncedUsers,
            }));
          }}
          onAuthSuccess={async (user, rememberMe = true) => {
            const activeStoreId = DEFAULT_STORE_ID;
            setActiveStoreId(activeStoreId);
            saveCurrentSession(user, rememberMe);
            skipImmediateLoginParityRef.current = true;

            // 1. Run structural IndexedDB migration & persistence check BEFORE setting currentUser
            //    so live cloud listeners / parity checks NEVER fire before IDB & cursor are verified.
            const migration = await runStructuralIdbMigration(activeStoreId, {
              currentState: dataRef.current,
              authenticatedUser: user,
            }).catch(() => null);

            const baseStoreData = migration?.mergedLocalData || loadStoredData(activeStoreId);
            const hasOfflineData =
              Boolean(migration?.hasPersistentOfflineData) ||
              (baseStoreData.inventory?.length || 0) > 0 ||
              (baseStoreData.sales?.length || 0) > 0 ||
              (baseStoreData.khata?.length || 0) > 0;

            if (hasOfflineData && !getStoreSyncBaselineIso(activeStoreId)) {
              const derived =
                migration?.derivedBaselineIso ||
                deriveCursorFromLocalData(baseStoreData) ||
                new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
              setStoreSyncBaselineIso(activeStoreId, derived);
            }

            // Ensure authenticated user record exists in local pool; sync to Firestore ONLY if missing/changed
            const poolUsers =
              (migration?.cachedUsers && migration.cachedUsers.length > 0 ? migration.cachedUsers : null) ||
              (baseStoreData.users && baseStoreData.users.length > 0 ? baseStoreData.users : null) ||
              dataRef.current.users ||
              [];
            const knownUser = poolUsers.find(u => u.id === user.id);
            const userNeedsCloudSync =
              !knownUser ||
              knownUser.storeId !== activeStoreId ||
              knownUser.password !== user.password ||
              knownUser.role !== user.role ||
              knownUser.is2faEnabled !== user.is2faEnabled ||
              knownUser.totpSecret !== user.totpSecret;

            const shouldBootstrapCloud =
              !hasOfflineData &&
              migration?.syncDecision !== 'skip_cloud_full_sync' &&
              !getStoreSyncBaselineIso(activeStoreId);

            // 2. If genuinely new device (empty IndexedDB), register the single-flight bootstrap promise
            //    BEFORE mounting authenticated listeners so subscribeToStoreFullData waits for maxServerDocMs cursor.
            const bootstrapPromise = shouldBootstrapCloud
              ? loadAppDataFromFirestoreWithMeta(activeStoreId, {
                  skipSubcollectionsIfRecentMs: 10 * 60 * 1000,
                })
              : null;

            if (bootstrapPromise) {
              registerInFlightCloudSync(activeStoreId, bootstrapPromise);
            }

            // 3. Unlock authenticated UI with verified IndexedDB data immediately
            const initialPerms = getEffectiveRolePermissions(
              user.role,
              baseStoreData.settings?.salesmanPermissions
            );
            setActiveTab(window.innerWidth < 1024 ? 'home' : getFirstAllowedDesktopTab(initialPerms));

            setData(prev => {
              const base =
                (prev.inventory && prev.inventory.length > 0) || (prev.sales && prev.sales.length > 0)
                  ? mergeAppData(baseStoreData, prev)
                  : baseStoreData;
              const currentUsers = (base.users || []).filter(
                u => u && u.id && (u.role !== 'admin' || u.id === user.id)
              );
              const updatedUsers = currentUsers.some(u => u.id === user.id) ? currentUsers : [user, ...currentUsers];

              return {
                ...base,
                users: updatedUsers,
                currentUser: user,
                currentRole: user.role,
              };
            });
            isInitialSyncDoneRef.current = true;

            // Flush any queued offline writes cleanly & rehydrate locally cached media
            processPendingWritesQueue().catch(() => {});
            hydrateMissingMediaInBackground(baseStoreData, activeStoreId);

            if (userNeedsCloudSync) {
              saveUserToFirestore(user, activeStoreId).catch(() => {});
            }

            // 4. Returning device with persistent IndexedDB data: skip full cloud fetch completely
            if (!bootstrapPromise) {
              return;
            }

            // 5. Genuine new device: await single registered bootstrap & stamp IDB migration receipt
            try {
              const pendingOps = await getPendingWrites().catch(() => []);
              const { data: remoteData, fromServer, isFullSnapshot } = await bootstrapPromise;
              if (remoteData) {
                const baseSnap = dataRef.current;
                const preMerged =
                  pendingOps.length === 0 && fromServer && isFullSnapshot
                    ? reconcileWithAuthoritativeCloud(baseSnap, remoteData as AppData)
                    : mergeAppData(baseSnap, remoteData);

                const rUsers = (preMerged.users || []).filter(
                  u => u && u.id && (u.role !== 'admin' || u.id === user.id)
                );
                const rUpdatedUsers = rUsers.some(u => u.id === user.id) ? rUsers : [user, ...rUsers];
                const finalBootstrapData: AppData = {
                  ...preMerged,
                  users: rUpdatedUsers,
                  currentUser: user,
                  currentRole: user.role,
                };

                setData(prev => ({
                  ...finalBootstrapData,
                  currentUser: prev.currentUser || user,
                  currentRole: prev.currentRole || user.role,
                }));

                await markCloudBootstrapCompleted(activeStoreId, finalBootstrapData);
                hydrateMissingMediaInBackground(finalBootstrapData, activeStoreId);

                if (fromServer && isFullSnapshot) {
                  enqueuePreservedLocalSalesIfMissingFromCloud(
                    finalBootstrapData,
                    remoteData,
                    activeStoreId
                  ).catch(() => {});
                }
                pruneAndDeduplicatePendingWrites(finalBootstrapData).catch(() => {});
              }
            } catch (err) {
              console.warn('Background remote load on auth notice:', err);
            } finally {
              unregisterInFlightCloudSync(activeStoreId, bootstrapPromise);
            }
          }}
          settings={data.settings}
        />
      </>
    );
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-slate-50 text-slate-800 app-root-container">
      {/* Global iOS Fluid Liquid Ambient Canvas (Zero-cost radial gradient glow, no GPU blur lag) */}
      <div className="ios-liquid-canvas print:hidden" aria-hidden="true">
        <div
          className="ios-liquid-orb-a absolute -top-20 -left-20 w-80 h-80 sm:w-[28rem] sm:h-[28rem] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(56,189,248,0.22) 0%, rgba(99,102,241,0.08) 52%, transparent 72%)' }}
        />
        <div
          className="ios-liquid-orb-b absolute top-1/3 -right-24 w-80 h-80 sm:w-[30rem] sm:h-[30rem] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(167,139,250,0.18) 0%, rgba(192,132,252,0.07) 52%, transparent 72%)' }}
        />
        <div
          className="ios-liquid-orb-c absolute -bottom-24 left-1/4 w-72 h-72 sm:w-[26rem] sm:h-[26rem] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(52,211,153,0.16) 0%, rgba(45,212,191,0.06) 52%, transparent 72%)' }}
        />
      </div>

      {/* PWA Offline & Automatic Update Notification */}
      <PWAUpdateBanner />

      {/* Sidebar Navigation */}
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        onOpenSettings={() => handleSelectTab('settings')}
        onOpenUsedMobiles={() => setUsedMobilesModalOpen(true)}
        isUsedMobilesOpen={usedMobilesModalOpen}
        settings={data.settings}
        activityCount={(data.activities || []).length}
        currentRole={data.currentRole || 'admin'}
        permissions={effectivePermissions}
      />

      {/* Main Viewport Container */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative z-10">
        {gmpQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}
        {/* Top Header with Menu Toggle */}
        <Header
          activeTab={activeTab}
          isMenuOpen={isMenuOpen}
          onToggleMenu={() => setIsMenuOpen(prev => !prev)}
          onSwitchTab={handleSelectTab}
          onOpenModal={handleOpenModal}
          onOpenSettings={() => handleSelectTab('settings')}
          onOpenTabSettings={() => setTabSettingsModalOpen(true)}
          onToggleTheme={handleToggleTheme}
          settings={data.settings}
          currentRole={data.currentRole || 'admin'}
          currentUser={data.currentUser}
          onLogout={handleLogout}
          onRefreshData={handleManualSyncData}
          appData={data}
          permissions={effectivePermissions}
        />

        {/* Main Content Viewport - Keeps Mobile Home Launcher pre-laid-out & GPU-cached for 0ms smooth back */}
        <main className="relative flex-1 overflow-hidden flex flex-col">
          <div
            aria-hidden={activeTab !== 'home'}
            className={`lg:hidden absolute inset-0 overflow-hidden p-2.5 pb-[calc(0.65rem+env(safe-area-inset-bottom,0px))] flex flex-col transition-opacity duration-150 ease-out ${
              activeTab === 'home'
                ? 'opacity-100 pointer-events-auto z-10'
                : 'opacity-0 pointer-events-none z-0'
            }`}
          >
            <MobileHomeLauncher
              currentRole={data.currentRole || 'admin'}
              permissions={effectivePermissions}
              shopName={data.settings.shopName}
              currency={data.settings.currency}
              cashInHand={homeCashSummary.cashInHand}
              todaySales={homeCashSummary.totalSales}
              pendingKhataTotal={homePendingKhataTotal}
              inventoryCount={(data.inventory || []).filter(i => i.status !== 'ARCHIVED').length}
              activityCount={(data.activities || []).length}
              inventory={data.inventory}
              categories={data.categories}
              onSelectTab={handleSelectTab}
              onOpenSettings={() => handleSelectTab('settings')}
              onOpenAddUsedStock={() => {
                if (!(effectivePermissions.canAddUsedMobile ?? effectivePermissions.canEditInventory)) {
                  showToast('Permission Denied: Adding used mobile stock is disabled for your role', 'error');
                  return;
                }
                setEditStockItem(null);
                setStockInitialCategory(resolveUsedCategoryName(data.categories || []));
                setStockModalOpen(true);
              }}
              onEditStockItem={
                effectivePermissions.canEditInventory
                  ? item => {
                      setStockInitialCategory(undefined);
                      setEditStockItem(item);
                      setStockModalOpen(true);
                    }
                  : undefined
              }
              onOpenUsedMobiles={() => setUsedMobilesModalOpen(true)}
            />
          </div>

          {activeTab !== 'home' && (
            <div
              ref={mainScrollRef}
              className={`relative z-20 flex-1 w-full overflow-y-auto touch-pan-y ${
                activeTab === 'pos'
                  ? 'p-2 sm:p-3 lg:p-3 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] lg:pb-4'
                  : 'p-2.5 sm:p-5 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] lg:pb-6'
              }`}
            >
              <div className={activeTab === 'pos' ? 'w-full flex flex-col lg:min-h-0' : 'max-w-7xl mx-auto'}>

            {activeTab === 'dashboard' && effectivePermissions.canViewDashboard && (
              <DashboardTab
                data={data}
                permissions={effectivePermissions}
                onSwitchTab={handleSelectTab}
                onOpenModal={handleOpenModal}
                onOpenSettings={() => setTabSettingsModalOpen(true)}
              />
            )}

            {activeTab === 'pos' && effectivePermissions.canCreateSale && (
              <PosTab
                inventory={data.inventory}
                sales={data.sales || []}
                imeiRecords={data.imeiRecords || []}
                supplierPurchases={data.supplierPurchases || []}
                salesReturns={data.salesReturns || []}
                currency={data.settings.currency}
                categories={data.categories || ['Android Mobile', 'Keypad Mobile']}
                khataCustomers={data.khata || []}
                onlineAccounts={data.onlineAccounts || []}
                settings={data.settings}
                permissions={effectivePermissions}
                posPreferences={data.tabPreferences?.pos}
                onOpenPosSettings={() => setTabSettingsModalOpen(true)}
                onCompleteSale={handleCompleteSale}
                onCompleteEditedSale={handleReplaceEditedSale}
                onOpenAddStock={
                  (effectivePermissions.canAddNewProduct ?? effectivePermissions.canEditInventory)
                    ? () => {
                        setEditStockItem(null);
                        setStockInitialCategory(undefined);
                        setStockModalOpen(true);
                      }
                    : undefined
                }
                onOpenPdfReport={
                  (effectivePermissions.canExportSalesReport ?? true)
                    ? () => handleOpenPdfReport('sales')
                    : undefined
                }
                onOpenSalesReturn={effectivePermissions.canProcessReturns ? handleOpenSalesReturn : undefined}
                onViewReceipt={sale => {
                  setActiveReceiptSale(sale);
                  setReceiptModalOpen(true);
                }}
                onCancelSale={effectivePermissions.canDeleteSale ? handleCancelSale : undefined}
                onDeleteSale={effectivePermissions.canDeleteSale ? handleDeleteSale : undefined}
                onUpdateSale={handleUpdateSale}
                onUpdateOnlineAccount={handleUpdateOnlineAccount}
                saleToEdit={saleToEdit}
                onClearSaleToEdit={() => setSaleToEdit(null)}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'inventory' && effectivePermissions.canViewInventory && (
              <InventoryTab
                inventory={data.inventory}
                currency={data.settings.currency}
                categories={data.categories || ['Android Mobile', 'Keypad Mobile']}
                stockAdjustments={data.stockAdjustments || []}
                activities={data.activities || []}
                sales={data.sales || []}
                salesReturns={data.salesReturns || []}
                supplierPurchases={data.supplierPurchases || []}
                imeiRecords={data.imeiRecords || []}
                isAdmin={(data.currentRole || 'admin') === 'admin'}
                permissions={effectivePermissions}
                onOpenAddModal={() => {
                  setEditStockItem(null);
                  setStockInitialCategory(undefined);
                  setStockModalOpen(true);
                }}
                onOpenEditModal={item => {
                  setStockInitialCategory(undefined);
                  setEditStockItem(item);
                  setStockModalOpen(true);
                }}
                onDeleteItem={handleDeleteInventory}
                onPermanentDeleteItem={handlePermanentDeleteInventory}
                onRestoreItem={handleRestoreInventory}
                onAddCategory={handleAddCategory}
                onDeleteCategory={handleDeleteCategory}
                onRenameCategory={handleRenameCategory}
                onOpenPdfReport={(cat?: string) => handleOpenPdfReport('inventory', cat)}
                onOpenUsedMobiles={() => setUsedMobilesModalOpen(true)}
                onOpenAddUsedStock={() => {
                  setEditStockItem(null);
                  setStockInitialCategory(resolveUsedCategoryName(data.categories || []));
                  setStockModalOpen(true);
                }}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'purchases' && effectivePermissions.canManagePurchases && (
              <PurchasesTab
                purchases={data.supplierPurchases || []}
                currency={data.settings.currency}
                categories={data.categories || ['Android Mobile', 'Keypad Mobile']}
                inventory={data.inventory}
                imeiRecords={data.imeiRecords || []}
                sales={data.sales || []}
                salesReturns={data.salesReturns || []}
                onlineAccounts={data.onlineAccounts || []}
                appData={data}
                isAdmin={(data.currentRole || 'admin') === 'admin'}
                permissions={effectivePermissions}
                currentUserId={data.currentUser?.id}
                currentUserName={data.currentUser?.name}
                onSavePurchase={handleSavePurchase}
                onUpdatePurchase={handleUpdatePurchase}
                onDeletePurchase={handleDeletePurchase}
                onReversePurchase={handleReversePurchase}
                onSettlePurchaseDue={handleSettlePurchaseDue}
                onAddInventoryProduct={handleAddProductFromPurchases}
                onAddCategory={handleAddCategory}
                onRenameCategory={handleRenameCategory}
                onOpenPdfReport={() => handleOpenPdfReport('purchases')}
                onRecoverMissingPurchases={handleRecoverMissingPurchases}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'barcode' &&
              effectivePermissions.canViewInventory &&
              effectivePermissions.canUseBarcodeGenerator !== false && (
              <BarcodeGenerator
                inventory={data.inventory}
                settings={data.settings}
                permissions={effectivePermissions}
              />
            )}

            {activeTab === 'khata' && effectivePermissions.canManageKhata && (
              <KhataTab
                khata={data.khata}
                settings={data.settings}
                sales={data.sales || []}
                salesReturns={data.salesReturns || []}
                supplierPurchases={data.supplierPurchases || []}
                isAdmin={(data.currentRole || 'admin') === 'admin'}
                permissions={effectivePermissions}
                onOpenAddModal={() => setAddKhataModalOpen(true)}
                onOpenSettleModal={cust => {
                  setSettleCustomer(cust);
                  setSettleKhataModalOpen(true);
                }}
                onDeleteCustomer={handleDeleteKhataCustomer}
                onAddTransaction={handleUpdateKhataBalance}
                onEditTransaction={handleEditKhataTransaction}
                onUpdateCustomer={handleSaveKhataCustomer}
                onDeleteTransaction={handleDeleteKhataTransaction}
                onViewReceipt={sale => {
                  setActiveReceiptSale(sale);
                  setReceiptModalOpen(true);
                }}
                onEditSale={
                  effectivePermissions.canCreateSale && (effectivePermissions.canEditCompletedSale ?? true)
                    ? sale => {
                        setSaleToEdit(sale);
                        handleSelectTab('pos');
                      }
                    : undefined
                }
                selectedCustomerId={selectedKhataCustomerId}
                onClearSelectedCustomer={() => setSelectedKhataCustomerId(null)}
                onOpenPdfReport={() => handleOpenPdfReport('khata')}
                onGoToPurchases={() => handleSelectTab('purchases')}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'expenses' && effectivePermissions.canManageExpenses && (
              <ExpensesTab
                expenses={data.expenses}
                currency={data.settings.currency}
                categories={data.expenseCategories || defaultExpenseCategories}
                isAdmin={(data.currentRole || 'admin') === 'admin'}
                permissions={effectivePermissions}
                onOpenAddModal={() => setExpenseModalOpen(true)}
                onOpenManageCategories={() => setExpenseCategoryModalOpen(true)}
                onDeleteExpense={handleDeleteExpense}
                onOpenSettings={() => setTabSettingsModalOpen(true)}
                onOpenPdfReport={() => handleOpenPdfReport('expenses')}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'dailyClosing' && effectivePermissions.canManageDailyClosing && (
              <DailyClosingTab
                data={data}
                isAdmin={(data.currentRole || 'admin') === 'admin'}
                permissions={effectivePermissions}
                onSaveClosing={handleSaveDailyClosing}
                onDeleteClosing={handleDeleteDailyClosing}
                onAddOnlineAccount={handleAddOnlineAccount}
                onUpdateOnlineAccount={handleUpdateOnlineAccount}
                onDeleteOnlineAccount={handleDeleteOnlineAccount}
                onOpenSettings={() => setTabSettingsModalOpen(true)}
                onOpenPdfReport={() => handleOpenPdfReport('dailyClosing')}
                onBackToHome={() => handleSelectTab(getRootTab())}
              />
            )}

            {activeTab === 'reports' && effectivePermissions.canViewReports && (
              <ReportsTab
                data={data}
                permissions={effectivePermissions}
                onViewReceipt={sale => {
                  setActiveReceiptSale(sale);
                  setReceiptModalOpen(true);
                }}
                onOpenSalesReturn={effectivePermissions.canProcessReturns ? handleOpenSalesReturn : undefined}
                onEditSale={
                  effectivePermissions.canCreateSale && (effectivePermissions.canEditCompletedSale ?? true)
                    ? sale => {
                        setSaleToEdit(sale);
                        handleSelectTab('pos');
                      }
                    : undefined
                }
                onDeleteSale={effectivePermissions.canDeleteSale ? handleDeleteSale : undefined}
              />
            )}

            {activeTab === 'activity' && effectivePermissions.canViewAuditLogs && (
              <ActivityCenterTab
                activities={data.activities || []}
                onClearActivities={() => {
                  const currentIds = (data.activities || []).map(a => a.id).filter(Boolean);
                  const now = new Date().toISOString();
                  const tombRes = addTombstonesToMap(
                    data.deletedIds,
                    'activities',
                    currentIds,
                    data.deletedInventoryIds
                  );
                  setData(prev => {
                    const prevIds = (prev.activities || []).map(a => a.id).filter(Boolean);
                    const prevTomb = addTombstonesToMap(
                      prev.deletedIds,
                      'activities',
                      prevIds,
                      prev.deletedInventoryIds
                    );
                    return {
                      ...prev,
                      lastModified: now,
                      activities: [],
                      deletedIds: prevTomb.deletedIds,
                      deletedInventoryIds: prevTomb.deletedInventoryIds,
                    };
                  });
                  clearActivitiesFromFirestore(currentIds).catch(() => {});
                  saveRootConfigToFirestore({
                    deletedIds: tombRes.deletedIds,
                    deletedInventoryIds: tombRes.deletedInventoryIds,
                  }).catch(() => {});
                  showToast('Activities log cleared', 'info');
                }}
                onOpenPdfReport={() => handleOpenPdfReport('activity')}
              />
            )}

            {activeTab === 'settings' && effectivePermissions.canChangeSettings && (
              <Settings
                isFullScreenPage
                onClose={() => handleSelectTab(getRootTab())}
                onBackToHome={() => handleSelectTab(getRootTab())}
                settings={data.settings}
                onSaveSettings={handleSaveSettings}
                fullData={data}
                onRecoverMissingData={handleRecoverMissingData}
                permissions={effectivePermissions}
                onReplaceData={(newData: AppData) => {
                  const now = new Date().toISOString();
                  const stamped: AppData = {
                    ...newData,
                    lastModified: now,
                    settingsUpdatedAt: now,
                    categoriesUpdatedAt: now,
                    expenseCategoriesUpdatedAt: now,
                    onlineAccountsUpdatedAt: now,
                    tabPreferencesUpdatedAt: now,
                    usersUpdatedAt: now,
                    migrationDone: true,
                    currentUser: data.currentUser,
                    currentRole: data.currentRole || data.currentUser?.role || 'admin',
                  };
                  clearOfflineSaleJournal(DEFAULT_STORE_ID);
                  setData(stamped);
                  saveStoredData(stamped, DEFAULT_STORE_ID);
                  saveAppDataToFirestore(stamped, DEFAULT_STORE_ID).catch(() => {});
                  showToast('Backup restored successfully', 'success');
                }}
                onUpdateUsers={(users: UserAccount[]) => {
                  const now = new Date().toISOString();
                  const activeSid = DEFAULT_STORE_ID;
                  const updatedSelf = data.currentUser
                    ? users.find(u => u.id === data.currentUser?.id) || data.currentUser
                    : data.currentUser;
                  const updatedData = {
                    ...data,
                    users,
                    currentUser: updatedSelf,
                    usersUpdatedAt: now,
                    lastModified: now,
                  };
                  setData(updatedData);
                  saveStoredData(updatedData, activeSid);
                  if (updatedSelf && updatedSelf !== data.currentUser) {
                    saveCurrentSession(updatedSelf, true);
                  }
                  saveRootConfigToFirestore(
                    { users, usersUpdatedAt: now },
                    activeSid
                  ).catch(err => {
                    console.warn('Firestore users sync warning:', err);
                  });
                  users.forEach(u => saveUserToFirestore(u, activeSid).catch(() => {}));
                }}
              />
            )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Global Application Modals */}
      <StockModal
        isOpen={stockModalOpen}
        onClose={() => {
          setStockModalOpen(false);
          setStockInitialCategory(undefined);
        }}
        onSave={handleSaveStock}
        editItem={editStockItem}
        initialCategory={stockInitialCategory}
        currency={data.settings.currency}
        categories={data.categories}
        inventory={data.inventory}
        imeiRecords={data.imeiRecords || []}
        sales={data.sales || []}
        salesReturns={data.salesReturns || []}
        onAddCategory={handleAddCategory}
        onRenameCategory={handleRenameCategory}
        onStockAdjustment={handleStockAdjustment}
        isAdmin={(data.currentRole || 'admin') === 'admin'}
        permissions={effectivePermissions}
        khata={data.khata || []}
        supplierPurchases={data.supplierPurchases || []}
      />

      <UsedMobilesModal
        isOpen={usedMobilesModalOpen}
        onClose={() => setUsedMobilesModalOpen(false)}
        inventory={data.inventory}
        categories={data.categories}
        settings={data.settings}
        supplierPurchases={data.supplierPurchases || []}
        imeiRecords={data.imeiRecords || []}
        sales={data.sales || []}
        salesReturns={data.salesReturns || []}
        isAdmin={(data.currentRole || 'admin') === 'admin'}
        permissions={effectivePermissions}
        onOpenAddUsedStock={() => {
          setEditStockItem(null);
          setStockInitialCategory(resolveUsedCategoryName(data.categories || []));
          setStockModalOpen(true);
        }}
        onEditStockItem={item => {
          setStockInitialCategory(undefined);
          setEditStockItem(item);
          setStockModalOpen(true);
        }}
      />

      <AddKhataModal
        isOpen={addKhataModalOpen}
        onClose={() => setAddKhataModalOpen(false)}
        onSave={handleSaveKhataCustomer}
        currency={data.settings.currency}
        sales={data.sales || []}
        supplierPurchases={data.supplierPurchases || []}
        existingKhata={data.khata || []}
      />

      <SettleKhataModal
        isOpen={settleKhataModalOpen}
        onClose={() => {
          setSettleKhataModalOpen(false);
          setSettleCustomer(null);
        }}
        customer={settleCustomer}
        currency={data.settings.currency}
        onSave={handleUpdateKhataBalance}
      />

      <ExpenseModal
        isOpen={expenseModalOpen}
        onClose={() => setExpenseModalOpen(false)}
        onSave={handleSaveExpense}
        currency={data.settings.currency}
        categories={data.expenseCategories || defaultExpenseCategories}
        onlineAccounts={data.onlineAccounts || []}
        onOpenManageCategories={() => {
          setExpenseModalOpen(false);
          setExpenseCategoryModalOpen(true);
        }}
      />

      <ExpenseCategoryModal
        isOpen={expenseCategoryModalOpen}
        onClose={() => setExpenseCategoryModalOpen(false)}
        categories={data.expenseCategories || defaultExpenseCategories}
        expenses={data.expenses}
        onAddCategory={handleAddExpenseCategory}
        onDeleteCategory={handleDeleteExpenseCategory}
        onRenameCategory={handleRenameExpenseCategory}
      />

      <TabSettingsModal
        isOpen={tabSettingsModalOpen}
        onClose={() => setTabSettingsModalOpen(false)}
        activeTab={activeTab}
        preferences={data.tabPreferences || {}}
        onSavePreferences={(tabId: string, prefs: Record<string, unknown>) => {
          const now = new Date().toISOString();
          const nextTabPreferences = {
            ...(dataRef.current.tabPreferences || {}),
            [tabId]: prefs,
          };
          const chartPref = prefs.showChart;
          const syncGraphSetting =
            tabId === 'dashboard' && typeof chartPref === 'boolean';
          const nextSettings: ShopSettings = syncGraphSetting
            ? { ...dataRef.current.settings, showDashboardGraph: chartPref }
            : dataRef.current.settings;

          setData(prev => ({
            ...prev,
            lastModified: now,
            tabPreferencesUpdatedAt: now,
            ...(syncGraphSetting ? { settingsUpdatedAt: now, settings: nextSettings } : {}),
            tabPreferences: {
              ...(prev.tabPreferences || {}),
              [tabId]: prefs,
            },
          }));
          saveRootConfigToFirestore({
            tabPreferences: nextTabPreferences,
            tabPreferencesUpdatedAt: now,
            ...(syncGraphSetting ? { settings: nextSettings, settingsUpdatedAt: now } : {}),
          }).catch(err => {
            console.warn('Firestore tab preferences sync warning:', err);
          });
          showToast('Tab settings saved', 'success');
        }}
      />

      <ReceiptModal
        isOpen={receiptModalOpen}
        onClose={() => setReceiptModalOpen(false)}
        sale={activeReceiptSale}
        settings={data.settings}
        permissions={effectivePermissions}
        onOpenSalesReturn={
          effectivePermissions.canProcessReturns
            ? sale => {
                setReceiptModalOpen(false);
                handleOpenSalesReturn(sale);
              }
            : undefined
        }
        onEditSale={
          effectivePermissions.canCreateSale && (effectivePermissions.canEditCompletedSale ?? true)
            ? sale => {
                setReceiptModalOpen(false);
                setSaleToEdit(sale);
                handleSelectTab('pos');
              }
            : undefined
        }
        onDeleteSale={effectivePermissions.canDeleteSale ? handleDeleteSale : undefined}
      />

      <SalesReturnModal
        isOpen={salesReturnModalOpen}
        onClose={() => {
          setSalesReturnModalOpen(false);
          setSalesReturnInitialSale(null);
        }}
        sales={data.sales || []}
        inventory={data.inventory}
        imeiRecords={data.imeiRecords || []}
        khata={data.khata || []}
        currency={data.settings.currency}
        salesReturns={data.salesReturns || []}
        initialSale={salesReturnInitialSale}
        onlineAccounts={data.onlineAccounts || []}
        onProcessReturn={handleSaveSalesReturn}
      />

      <PdfExportModal
        isOpen={pdfModalOpen}
        onClose={() => setPdfModalOpen(false)}
        data={data}
        permissions={effectivePermissions}
        tab={pdfModalTab}
        initialCategory={pdfModalCategory}
      />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <FormDraftProvider>
        <AppContent />
      </FormDraftProvider>
    </ToastProvider>
  );
}
