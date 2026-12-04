import { useState, Dispatch, SetStateAction } from 'react';
import {
  AppData,
  InventoryItem,
  StockAdjustment,
  StockAdjustmentReason,
  ActivityLog,
} from '../types';
import { recordImeisAvailable, diffChangedImeiRecords, isUsedCategory, validatePriceHierarchy, cleanCategoryDisplayName, normalizeCategoryKey } from '../utils/imeiManager';
import {
  saveInventoryItemToFirestore,
  deleteInventoryItemFromFirestore,
  saveRootConfigToFirestore,
  saveStockAdjustmentToFirestore,
  saveImeiRecordsBatchToFirestore,
  savePurchasesLedgerBatchToFirestore,
  savePurchaseToFirestore,
  addTombstonesToMap,
  removeTombstoneFromMap,
} from '../utils/storage';
import { hasPermission } from '../utils/permissions';
import { generateEntityId } from '../utils/id';

interface UseInventoryProps {
  data: AppData;
  setData: Dispatch<SetStateAction<AppData>>;
  logActivity: (
    category: ActivityLog['category'],
    title: string,
    details: string,
    type?: ActivityLog['type'],
    relatedRecordId?: string,
    beforeValue?: string,
    afterValue?: string
  ) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

export function useInventory({ data, setData, logActivity, showToast }: UseInventoryProps) {
  const [stockModalOpen, setStockModalOpen] = useState(false);
  const [editStockItem, setEditStockItem] = useState<InventoryItem | null>(null);

  /**
   * Centralized Stock Adjustment Logger
   */
  const handleStockAdjustment = (adj: Omit<StockAdjustment, 'id' | 'adjustedAt'>) => {
    const now = new Date().toISOString();
    const newAdjustment: StockAdjustment = {
      ...adj,
      id: generateEntityId('ADJ'),
      adjustedAt: now,
      updatedAt: now,
    };

    setData(prev => ({
      ...prev,
      lastModified: now,
      stockAdjustments: [newAdjustment, ...(prev.stockAdjustments || [])],
    }));

    saveStockAdjustmentToFirestore(newAdjustment).catch(() => {});

    logActivity(
      'Inventory',
      `Stock Adjusted: ${adj.productName} (${adj.difference > 0 ? `+${adj.difference}` : adj.difference} units)`,
      `Reason: ${adj.reason} | Previous: ${adj.previousQty} -> New: ${adj.newQty}${adj.notes ? ` | Note: ${adj.notes}` : ''}`,
      'update',
      adj.productId
    );
  };

  /**
   * Inventory Save Handler: Single Product, Multi-Variant Mobile, or Batch Insert
   */
  const handleSaveStock = (
    itemData: Omit<InventoryItem, 'id' | 'createdAt'> | Omit<InventoryItem, 'id' | 'createdAt'>[],
    existingId?: string,
    adjustment?: {
      reason: StockAdjustmentReason | string;
      notes?: string;
    }
  ) => {
    if (!hasPermission(data.currentRole || 'admin', 'canEditInventory', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Inventory editing is restricted by Admin', 'error');
      return;
    }

    const now = new Date().toISOString();
    const itemsList = Array.isArray(itemData) ? itemData : [itemData];

    // Enforce strict Cost < Wholesale < Sale price hierarchy across all submitted products/variants
    for (const item of itemsList) {
      if (item.variants && item.variants.length > 0) {
        for (let vIdx = 0; vIdx < item.variants.length; vIdx++) {
          const v = item.variants[vIdx];
          const vCheck = validatePriceHierarchy({
            costPrice: v.costPrice,
            wholesalePrice: v.wholesalePrice,
            salePrice: v.salePrice,
            label: `${item.name} (Variant #${vIdx + 1})`,
          });
          if (!vCheck.valid) {
            showToast(vCheck.error || 'Invalid price hierarchy: Cost < Wholesale < Sale required!', 'error');
            return;
          }
        }
      } else {
        const effWs =
          item.wholesalePrice !== undefined && item.wholesalePrice > 0
            ? item.wholesalePrice
            : undefined;
        const effSale = item.salePrice > 0 ? item.salePrice : undefined;
        const effCost = item.costPrice > 0 ? item.costPrice : undefined;
        const sCheck = validatePriceHierarchy({
          costPrice: effCost,
          wholesalePrice: effWs,
          salePrice: effSale,
          label: item.name,
        });
        if (!sCheck.valid) {
          showToast(sCheck.error || 'Invalid price hierarchy: Cost < Wholesale < Sale required!', 'error');
          return;
        }
      }
    }

    const collectMissingAlertsForItem = (item: Omit<InventoryItem, 'id' | 'createdAt'>): string => {
      const missing: string[] = [];
      if (!item.image) missing.push('Picture');
      if (item.variants && item.variants.length > 0) {
        item.variants.forEach((v, idx) => {
          const vLabel = [v.ram, v.storage, v.color?.trim()].filter(Boolean).join('/') || `Var #${idx + 1}`;
          const vMiss: string[] = [];
          if (v.costPrice === '' || v.costPrice === undefined) vMiss.push('Cost Price');
          if (v.salePrice === '' || v.salePrice === undefined) vMiss.push('Sale Price');
          if (v.wholesalePrice === '' || v.wholesalePrice === undefined) vMiss.push('Wholesale Price');
          const qtyCount = Math.max(1, Number(v.qty) || 1);
          const vImeis = v.imeis || [];
          const emptyImeis: string[] = [];
          for (let k = 0; k < qtyCount; k++) {
            if (!(vImeis[k] || '').trim()) emptyImeis.push(`#${k + 1}`);
          }
          if (emptyImeis.length > 0) {
            vMiss.push(`IMEI ${emptyImeis.slice(0, 4).join(', ')}${emptyImeis.length > 4 ? ` (+${emptyImeis.length - 4})` : ''}`);
          }
          if (vMiss.length > 0) missing.push(`${vLabel}: ${vMiss.join(', ')}`);
        });
      } else {
        if (!item.costPrice) missing.push('Cost Price');
        if (!item.salePrice) missing.push('Sale Price');
        if (item.wholesalePrice === undefined) missing.push('Wholesale Price');
        const catLower = (item.category || '').toLowerCase();
        const looksMobile =
          catLower.includes('android') ||
          catLower.includes('keypad') ||
          catLower.includes('smart') ||
          catLower.includes('feature') ||
          catLower.includes('mobile') ||
          catLower.includes('phone');
        if (looksMobile && item.qty > 0) {
          const enteredImeis =
            item.imeis && item.imeis.length > 0
              ? item.imeis.filter(Boolean).length
              : item.imei
              ? item.imei.split(',').map(s => s.trim()).filter(Boolean).length
              : 0;
          if (enteredImeis < item.qty) {
            const missingSlots: string[] = [];
            for (let k = enteredImeis; k < item.qty; k++) {
              missingSlots.push(`#${k + 1}`);
            }
            missing.push(`IMEI ${missingSlots.slice(0, 4).join(', ')}${missingSlots.length > 4 ? ` (+${missingSlots.length - 4})` : ''}`);
          }
        }
      }
      return missing.join(' | ');
    };

    if (existingId && itemsList.length === 1) {
      const singleItem = itemsList[0];
      const existingProduct = data.inventory.find(i => i.id === existingId);

      // If quantity changed and adjustment reason provided, log stock adjustment
      if (existingProduct && existingProduct.qty !== singleItem.qty && adjustment) {
        handleStockAdjustment({
          productId: existingId,
          productName: singleItem.name,
          previousQty: existingProduct.qty,
          newQty: singleItem.qty,
          difference: singleItem.qty - existingProduct.qty,
          reason: adjustment.reason,
          notes: adjustment.notes,
          adjustedBy: data.currentRole === 'salesman' ? (data.currentUser?.name || 'Salesman') : 'Admin',
        });
      }

      const updatedItem: InventoryItem = {
        ...singleItem,
        id: existingId,
        createdAt: existingProduct?.createdAt || now,
        updatedAt: now,
        status: singleItem.status || existingProduct?.status || 'ACTIVE',
        usedPurchaseHistory: singleItem.usedPurchaseHistory || existingProduct?.usedPurchaseHistory,
      };

      const syncedImeis = recordImeisAvailable({
        items: [updatedItem],
        existingImeiRecords: data.imeiRecords || [],
      });

      const cleanBase = singleItem.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      const otherLegacyIds: string[] = [];
      if (!isUsedCategory(singleItem.category)) {
        data.inventory.forEach(item => {
          if (item.id === existingId) return;
          if (isUsedCategory(item.category)) return;
          const itemBase = item.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
          if (
            singleItem.variants &&
            singleItem.variants.length > 0 &&
            item.category.toLowerCase() === singleItem.category.toLowerCase() &&
            itemBase === cleanBase
          ) {
            otherLegacyIds.push(item.id);
          }
        });
      }

      let nextTombstones = removeTombstoneFromMap(
        data.deletedIds,
        'inventory',
        existingId,
        data.deletedInventoryIds
      );
      if (otherLegacyIds.length > 0) {
        nextTombstones = addTombstonesToMap(
          nextTombstones.deletedIds,
          'inventory',
          otherLegacyIds,
          nextTombstones.deletedInventoryIds
        );
      }

      setData(prev => {
        const filteredInventory = prev.inventory.filter(
          item => item.id !== existingId && !otherLegacyIds.includes(item.id)
        );
        const updated = [updatedItem, ...filteredInventory];
        const updatedImeiRecords = recordImeisAvailable({
          items: [updatedItem],
          existingImeiRecords: prev.imeiRecords || [],
        });

        let prevTombstones = removeTombstoneFromMap(
          prev.deletedIds,
          'inventory',
          existingId,
          prev.deletedInventoryIds
        );
        if (otherLegacyIds.length > 0) {
          prevTombstones = addTombstonesToMap(
            prevTombstones.deletedIds,
            'inventory',
            otherLegacyIds,
            prevTombstones.deletedInventoryIds
          );
        }

        return {
          ...prev,
          lastModified: now,
          inventory: updated,
          imeiRecords: updatedImeiRecords,
          deletedIds: prevTombstones.deletedIds,
          deletedInventoryIds: prevTombstones.deletedInventoryIds,
        };
      });

      otherLegacyIds.forEach(oldId => {
        deleteInventoryItemFromFirestore(oldId).catch(err => console.warn(err));
      });
      if (otherLegacyIds.length > 0) {
        saveRootConfigToFirestore({
          deletedIds: nextTombstones.deletedIds,
          deletedInventoryIds: nextTombstones.deletedInventoryIds,
        }).catch(() => {});
      }

      saveInventoryItemToFirestore(updatedItem).catch(err => {
        console.warn('Firestore inventory update warning:', err);
      });
      const changedEditImeis = diffChangedImeiRecords(data.imeiRecords || [], syncedImeis);
      if (changedEditImeis.length > 0) {
        saveImeiRecordsBatchToFirestore(changedEditImeis).catch(() => {});
      }

      const editMissing = collectMissingAlertsForItem(singleItem);
      logActivity(
        'Inventory',
        `Updated Product: ${singleItem.name}`,
        `Category: ${singleItem.category}, Qty: ${singleItem.qty}, Sale: ${data.settings.currency} ${singleItem.salePrice}${editMissing ? ` | Missing Alerts: ${editMissing}` : ''}`,
        'update',
        existingId
      );
    } else {
      const newItems: InventoryItem[] = itemsList.map((item) => ({
        ...item,
        id: generateEntityId('STK'),
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      }));

      const newPurchases = itemsList.map((item) => ({
        id: generateEntityId('PL'),
        date: now,
        updatedAt: now,
        itemTitle: item.name,
        qty: item.qty,
        costPrice: item.costPrice,
        total: item.costPrice * item.qty,
      }));

      // Sync salePrice & wholesalePrice to any existing matching active inventory (all categories except Used Android)
      const normKey = (s?: string) => (s || '').trim().toLowerCase();
      const updatedExistingDocs: InventoryItem[] = [];
      const syncOldStockIfNeeded = (list: InventoryItem[]): InventoryItem[] => {
        return list.map(existing => {
          if (existing.status === 'ARCHIVED') return existing;
          const matchingNew = newItems.find(ni => {
            if (isUsedCategory(ni.category || existing.category)) return false;
            return (
              normKey(ni.name) === normKey(existing.name) &&
              normKey(ni.category) === normKey(existing.category)
            );
          });
          if (!matchingNew) return existing;

          const newSale = Number(matchingNew.salePrice) > 0 ? Number(matchingNew.salePrice) : undefined;
          const newWholesale =
            matchingNew.wholesalePrice !== undefined && Number(matchingNew.wholesalePrice) > 0
              ? Number(matchingNew.wholesalePrice)
              : undefined;
          if (newSale === undefined && newWholesale === undefined) return existing;

          let priceChanged = false;
          const nextSalePrice =
            newSale !== undefined && newSale !== existing.salePrice
              ? (priceChanged = true, newSale)
              : existing.salePrice;
          const nextWholesalePrice =
            newWholesale !== undefined && newWholesale !== existing.wholesalePrice
              ? (priceChanged = true, newWholesale)
              : existing.wholesalePrice;

          const updatedVariants = existing.variants?.map(v => {
            if (matchingNew.variants && matchingNew.variants.length > 0) {
              const matchedSpecVar = matchingNew.variants.find(
                nv =>
                  normKey(nv.ram) === normKey(v.ram) &&
                  normKey(nv.storage) === normKey(v.storage)
              );
              const srcVar = matchedSpecVar || (!normKey(v.ram) && !normKey(v.storage) ? matchingNew.variants[0] : undefined);
              if (!srcVar) return v;
              const varSale = srcVar.salePrice !== '' && Number(srcVar.salePrice) > 0 ? Number(srcVar.salePrice) : newSale;
              const varWs =
                srcVar.wholesalePrice !== undefined && srcVar.wholesalePrice !== '' && Number(srcVar.wholesalePrice) > 0
                  ? Number(srcVar.wholesalePrice)
                  : newWholesale;
              const nextVSale = varSale !== undefined ? varSale : v.salePrice;
              const nextVWs = varWs !== undefined ? varWs : v.wholesalePrice;
              if (nextVSale !== v.salePrice || nextVWs !== v.wholesalePrice) {
                priceChanged = true;
              }
              return {
                ...v,
                salePrice: nextVSale,
                wholesalePrice: nextVWs,
                autoSalePrice: varSale !== undefined ? false : v.autoSalePrice,
                autoWholesalePrice: varWs !== undefined ? false : v.autoWholesalePrice,
              };
            }
            const nextVSale = newSale !== undefined ? newSale : v.salePrice;
            const nextVWs = newWholesale !== undefined ? newWholesale : v.wholesalePrice;
            if (nextVSale !== v.salePrice || nextVWs !== v.wholesalePrice) {
              priceChanged = true;
            }
            return {
              ...v,
              salePrice: nextVSale,
              wholesalePrice: nextVWs,
              autoSalePrice: newSale !== undefined ? false : v.autoSalePrice,
              autoWholesalePrice: newWholesale !== undefined ? false : v.autoWholesalePrice,
            };
          });

          if (!priceChanged) return existing;

          const updated: InventoryItem = {
            ...existing,
            salePrice: nextSalePrice,
            wholesalePrice: nextWholesalePrice,
            variants: updatedVariants,
            updatedAt: now,
          };
          updatedExistingDocs.push(updated);
          return updated;
        });
      };

      const preSyncedExisting = syncOldStockIfNeeded(data.inventory);
      const syncedImeis = recordImeisAvailable({
        items: newItems,
        existingImeiRecords: data.imeiRecords || [],
      });

      setData(prev => {
        const updatedImeiRecords = recordImeisAvailable({
          items: newItems,
          existingImeiRecords: prev.imeiRecords || [],
        });

        const nextPrevInv = prev.inventory.map(existing => {
          const found = updatedExistingDocs.find(u => u.id === existing.id);
          return found || existing;
        });

        return {
          ...prev,
          lastModified: now,
          inventory: [...newItems, ...nextPrevInv],
          purchasesLedger: [...newPurchases, ...(prev.purchasesLedger || [])],
          imeiRecords: updatedImeiRecords,
        };
      });

      // Sync new & price-updated items to Firestore sub-collection
      for (const newItem of newItems) {
        saveInventoryItemToFirestore(newItem).catch(err => {
          console.warn('Firestore new item save warning:', err);
        });
      }
      for (const updatedOld of updatedExistingDocs) {
        saveInventoryItemToFirestore(updatedOld).catch(() => {});
      }
      void preSyncedExisting;
      savePurchasesLedgerBatchToFirestore(newPurchases).catch(() => {});
      const changedNewImeis = diffChangedImeiRecords(data.imeiRecords || [], syncedImeis);
      if (changedNewImeis.length > 0) {
        saveImeiRecordsBatchToFirestore(changedNewImeis).catch(() => {});
      }

      if (itemsList.length === 1) {
        const createMissing = collectMissingAlertsForItem(itemsList[0]);
        logActivity(
          'Inventory',
          `Added New Product: ${itemsList[0].name}`,
          `Stock: ${itemsList[0].qty} units @ Cost ${data.settings.currency} ${itemsList[0].costPrice}, Sale ${data.settings.currency} ${itemsList[0].salePrice}${createMissing ? ` | Missing Alerts: ${createMissing}` : ''}`,
          'create',
          newItems[0].id
        );
      } else {
        const batchMissing = itemsList
          .map(it => {
            const m = collectMissingAlertsForItem(it);
            return m ? `${it.name}: ${m}` : '';
          })
          .filter(Boolean)
          .join(' | ');
        logActivity(
          'Inventory',
          `Added ${itemsList.length} Mobile Variants for: ${itemsList[0].name.split('(')[0].trim()}`,
          `Total Batch: ${itemsList.reduce((acc, i) => acc + i.qty, 0)} units registered into inventory${batchMissing ? ` | Missing Alerts: ${batchMissing}` : ''}`,
          'create'
        );
      }
    }
  };

  /**
   * Delete / Archive an Inventory item
   */
  const handleDeleteInventory = (id: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteInventory', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Archiving inventory items is restricted by Admin', 'error');
      return;
    }

    const itemToDelete = data.inventory.find(item => item.id === id);
    if (!itemToDelete) return;

    const now = new Date().toISOString();
    const cleanBase = itemToDelete.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    const isUsedItem = isUsedCategory(itemToDelete.category);
    const relatedIds = isUsedItem
      ? [id]
      : data.inventory
          .filter(i => {
            if (i.id === id) return true;
            if (isUsedCategory(i.category)) return false;
            const iBase = i.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
            return i.category.toLowerCase() === itemToDelete.category.toLowerCase() && iBase === cleanBase;
          })
          .map(i => i.id);

    setData(prev => ({
      ...prev,
      lastModified: now,
      inventory: prev.inventory.map(item =>
        relatedIds.includes(item.id) ? { ...item, status: 'ARCHIVED' as const, updatedAt: now } : item
      ),
    }));

    relatedIds.forEach(targetId => {
      const it = data.inventory.find(i => i.id === targetId);
      if (it) {
        saveInventoryItemToFirestore({ ...it, status: 'ARCHIVED', updatedAt: now }).catch(() => {
          deleteInventoryItemFromFirestore(targetId).catch(err => {
            console.warn('Firestore delete item warning:', err);
          });
        });
      }
    });

    logActivity(
      'Inventory',
      `Archived Item: ${cleanBase || itemToDelete.name}`,
      `Removed from active stock (Category: ${itemToDelete.category})`,
      'delete',
      id
    );

    showToast(`Product "${cleanBase || itemToDelete.name}" archived from active catalog`, 'info');
  };

  /**
   * Permanent Delete an Inventory item completely from state and Firestore (with tombstones)
   */
  const handlePermanentDeleteInventory = (id: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteInventory', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Permanent deletion of inventory items is restricted by Admin', 'error');
      return;
    }

    const itemToDelete = data.inventory.find(item => item.id === id);
    if (!itemToDelete) return;

    const now = new Date().toISOString();
    const cleanBase = itemToDelete.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    const isUsedItem = isUsedCategory(itemToDelete.category);
    const relatedIds = isUsedItem
      ? [id]
      : data.inventory
          .filter(i => {
            if (i.id === id) return true;
            if (isUsedCategory(i.category)) return false;
            const iBase = i.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
            return i.category.toLowerCase() === itemToDelete.category.toLowerCase() && iBase === cleanBase;
          })
          .map(i => i.id);

    const removedImeiIds = (data.imeiRecords || [])
      .filter(rec => relatedIds.includes(rec.productId))
      .map(rec => rec.id || rec.imei)
      .filter(Boolean);

    let tombstoneRes = addTombstonesToMap(
      data.deletedIds,
      'inventory',
      relatedIds,
      data.deletedInventoryIds
    );
    if (removedImeiIds.length > 0) {
      tombstoneRes = addTombstonesToMap(
        tombstoneRes.deletedIds,
        'imeiRecords',
        removedImeiIds,
        tombstoneRes.deletedInventoryIds
      );
    }

    setData(prev => {
      let prevTombstones = addTombstonesToMap(
        prev.deletedIds,
        'inventory',
        relatedIds,
        prev.deletedInventoryIds
      );
      if (removedImeiIds.length > 0) {
        prevTombstones = addTombstonesToMap(
          prevTombstones.deletedIds,
          'imeiRecords',
          removedImeiIds,
          prevTombstones.deletedInventoryIds
        );
      }

      return {
        ...prev,
        lastModified: now,
        inventory: prev.inventory.filter(item => !relatedIds.includes(item.id)),
        imeiRecords: (prev.imeiRecords || []).filter(rec => !relatedIds.includes(rec.productId)),
        deletedIds: prevTombstones.deletedIds,
        deletedInventoryIds: prevTombstones.deletedInventoryIds,
      };
    });

    relatedIds.forEach(targetId => {
      deleteInventoryItemFromFirestore(targetId).catch(err => {
        console.warn('Firestore permanent delete item warning:', err);
      });
    });

    saveRootConfigToFirestore({
      deletedIds: tombstoneRes.deletedIds,
      deletedInventoryIds: tombstoneRes.deletedInventoryIds,
    }).catch(() => {});

    logActivity(
      'Inventory',
      `Permanently Deleted Product: ${cleanBase || itemToDelete.name}`,
      `Completely removed product record and all variants from system database (Category: ${itemToDelete.category})`,
      'delete',
      id
    );

    showToast(`Product "${cleanBase || itemToDelete.name}" permanently deleted!`, 'success');
  };

  /**
   * Restore an archived inventory item
   */
  const handleRestoreInventory = (id: string) => {
    if (!hasPermission(data.currentRole || 'admin', 'canDeleteInventory', data.settings?.salesmanPermissions)) {
      showToast('Permission Denied: Restoring archived inventory is restricted by Admin', 'error');
      return;
    }

    const itemToRestore = data.inventory.find(item => item.id === id);
    if (!itemToRestore) return;

    const now = new Date().toISOString();
    const updatedItem: InventoryItem = { ...itemToRestore, status: 'ACTIVE', updatedAt: now };
    const tombstones = removeTombstoneFromMap(
      data.deletedIds,
      'inventory',
      id,
      data.deletedInventoryIds
    );

    setData(prev => {
      const prevTombstones = removeTombstoneFromMap(
        prev.deletedIds,
        'inventory',
        id,
        prev.deletedInventoryIds
      );
      return {
        ...prev,
        lastModified: now,
        inventory: prev.inventory.map(item =>
          item.id === id ? { ...item, status: 'ACTIVE' as const, updatedAt: now } : item
        ),
        deletedIds: prevTombstones.deletedIds,
        deletedInventoryIds: prevTombstones.deletedInventoryIds,
      };
    });

    saveInventoryItemToFirestore(updatedItem).catch(err => {
      console.warn('Firestore restore item warning:', err);
    });
    saveRootConfigToFirestore({
      deletedIds: tombstones.deletedIds,
      deletedInventoryIds: tombstones.deletedInventoryIds,
    }).catch(() => {});

    logActivity(
      'Inventory',
      `Restored Item: ${itemToRestore.name}`,
      `Re-activated in active stock catalog`,
      'restore',
      id
    );

    showToast(`Product "${itemToRestore.name}" restored to active inventory!`, 'success');
  };

  const getMonotonicCategoryTs = (prevTs?: string): string => {
    const prevMs = prevTs ? Date.parse(prevTs) : 0;
    const safePrev = Number.isFinite(prevMs) ? prevMs : 0;
    return new Date(Math.max(Date.now(), safePrev + 1000)).toISOString();
  };

  const handleAddCategory = (catName: string) => {
    const trimmed = cleanCategoryDisplayName(catName);
    if (!trimmed) return;
    const lowerKey = normalizeCategoryKey(trimmed);
    if (data.categories.some(c => normalizeCategoryKey(c) === lowerKey)) return;

    const now = getMonotonicCategoryTs(data.categoriesUpdatedAt);
    const updatedCategories = [...data.categories, trimmed];
    setData(prev => {
      if (prev.categories.some(c => normalizeCategoryKey(c) === lowerKey)) {
        return prev;
      }
      const nextTs = getMonotonicCategoryTs(prev.categoriesUpdatedAt);
      return {
        ...prev,
        lastModified: nextTs,
        categoriesUpdatedAt: nextTs,
        categories: [...prev.categories, trimmed],
      };
    });

    saveRootConfigToFirestore({
      categories: updatedCategories,
      categoriesUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore category creation sync warning:', err);
    });

    logActivity('Category', `Created Category: ${trimmed}`, 'Added to product categories list', 'create');
    showToast(`Category "${trimmed}" added!`, 'success');
  };

  const handleDeleteCategory = (catName: string): boolean => {
    const targetLower = normalizeCategoryKey(catName);
    const nextTs = getMonotonicCategoryTs(data.categoriesUpdatedAt);
    const updatedCategories = data.categories.filter(
      c => normalizeCategoryKey(c) !== targetLower
    );

    try {
      const lastCat = localStorage.getItem('mobile_pos_last_selected_category');
      if (lastCat && normalizeCategoryKey(lastCat) === targetLower) {
        localStorage.removeItem('mobile_pos_last_selected_category');
      }
    } catch {
      // ignore storage errors
    }

    setData(prev => {
      const ts = getMonotonicCategoryTs(prev.categoriesUpdatedAt);
      return {
        ...prev,
        lastModified: ts,
        categoriesUpdatedAt: ts,
        categories: (prev.categories || []).filter(
          c => normalizeCategoryKey(c) !== targetLower
        ),
      };
    });

    saveRootConfigToFirestore({
      categories: updatedCategories,
      categoriesUpdatedAt: nextTs,
    }).catch(err => {
      console.warn('Firestore category deletion sync warning:', err);
    });

    logActivity('Category', `Deleted Category: ${catName}`, 'Removed from category lists', 'delete');
    showToast(`Category "${catName}" deleted!`, 'info');
    return true;
  };

  const handleRenameCategory = (oldName: string, newName: string): boolean => {
    const cleanOld = cleanCategoryDisplayName(oldName);
    const cleanNew = cleanCategoryDisplayName(newName);
    if (!cleanOld || !cleanNew) {
      showToast('Category name cannot be empty', 'warning');
      return false;
    }
    if (cleanOld === cleanNew) {
      return true;
    }
    const oldKey = normalizeCategoryKey(cleanOld);
    const newKey = normalizeCategoryKey(cleanNew);
    if (data.categories.some(c => normalizeCategoryKey(c) === newKey && normalizeCategoryKey(c) !== oldKey)) {
      showToast(`Category "${cleanNew}" already exists`, 'warning');
      return false;
    }

    const now = getMonotonicCategoryTs(data.categoriesUpdatedAt);
    const mappedCats = (data.categories || []).map(c =>
      normalizeCategoryKey(c) === oldKey ? cleanNew : cleanCategoryDisplayName(c) || c
    );
    const seenRename = new Set<string>();
    const updatedCategories = mappedCats.filter(c => {
      const k = normalizeCategoryKey(c);
      if (!k || seenRename.has(k)) return false;
      seenRename.add(k);
      return true;
    });
    if (!updatedCategories.some(c => normalizeCategoryKey(c) === newKey)) {
      updatedCategories.push(cleanNew);
    }

    const updatedInventoryToSync: InventoryItem[] = [];
    (data.inventory || []).forEach(item => {
      if (normalizeCategoryKey(item.category) === oldKey) {
        updatedInventoryToSync.push({ ...item, category: cleanNew, updatedAt: now });
      }
    });

    const updatedImeisToSync = (data.imeiRecords || [])
      .filter(rec => normalizeCategoryKey(rec.category) === oldKey)
      .map(rec => ({ ...rec, category: cleanNew, updatedAt: now }));

    const updatedPurchasesToSync = (data.supplierPurchases || [])
      .filter(pur => (pur.items || []).some(pi => normalizeCategoryKey(pi.category) === oldKey))
      .map(pur => ({
        ...pur,
        updatedAt: now,
        items: (pur.items || []).map(pi =>
          normalizeCategoryKey(pi.category) === oldKey
            ? { ...pi, category: cleanNew }
            : pi
        ),
      }));

    setData(prev => ({
      ...prev,
      lastModified: now,
      categoriesUpdatedAt: now,
      categories: updatedCategories,
      inventory: (prev.inventory || []).map(item =>
        normalizeCategoryKey(item.category) === oldKey
          ? { ...item, category: cleanNew, updatedAt: now }
          : item
      ),
      imeiRecords: (prev.imeiRecords || []).map(rec =>
        normalizeCategoryKey(rec.category) === oldKey
          ? { ...rec, category: cleanNew, updatedAt: now }
          : rec
      ),
      supplierPurchases: (prev.supplierPurchases || []).map(pur => ({
        ...pur,
        updatedAt: (pur.items || []).some(pi => normalizeCategoryKey(pi.category) === oldKey)
          ? now
          : pur.updatedAt,
        items: (pur.items || []).map(pi =>
          normalizeCategoryKey(pi.category) === oldKey
            ? { ...pi, category: cleanNew }
            : pi
        ),
      })),
    }));

    updatedInventoryToSync.forEach(item => {
      saveInventoryItemToFirestore(item).catch(err => {
        console.warn('Firestore category rename inventory sync warning:', err);
      });
    });
    updatedPurchasesToSync.forEach(pur => {
      savePurchaseToFirestore(pur).catch(() => {});
    });
    if (updatedImeisToSync.length > 0) {
      saveImeiRecordsBatchToFirestore(updatedImeisToSync).catch(() => {});
    }
    saveRootConfigToFirestore({
      categories: updatedCategories,
      categoriesUpdatedAt: now,
    }).catch(err => {
      console.warn('Firestore category rename config sync warning:', err);
    });

    logActivity(
      'Category',
      `Renamed Category: ${cleanOld} → ${cleanNew}`,
      `Updated across ${updatedInventoryToSync.length} inventory item(s)`,
      'update'
    );
    showToast(`Category renamed to "${cleanNew}"`, 'success');
    return true;
  };

  const handleAddProductFromPurchases = (item: Omit<InventoryItem, 'id' | 'createdAt'>): InventoryItem => {
    const now = new Date().toISOString();
    const newItem: InventoryItem = {
      ...item,
      id: generateEntityId('STK'),
      createdAt: now,
      updatedAt: now,
      status: 'ACTIVE',
    };

    const syncedImeis = recordImeisAvailable({
      items: [newItem],
      existingImeiRecords: data.imeiRecords || [],
    });
    setData(prev => {
      const updatedImeis = recordImeisAvailable({
        items: [newItem],
        existingImeiRecords: prev.imeiRecords || [],
      });
      return {
        ...prev,
        lastModified: now,
        inventory: [newItem, ...prev.inventory],
        imeiRecords: updatedImeis,
      };
    });

    saveInventoryItemToFirestore(newItem).catch(err => {
      console.warn('Firestore purchase item save warning:', err);
    });
    const changedPurchaseImeis = diffChangedImeiRecords(data.imeiRecords || [], syncedImeis);
    if (changedPurchaseImeis.length > 0) {
      saveImeiRecordsBatchToFirestore(changedPurchaseImeis).catch(() => {});
    }

    logActivity(
      'Inventory',
      `Registered New Inward Product: ${newItem.name}`,
      `Stock: ${newItem.qty} | Sale: ${data.settings.currency} ${newItem.salePrice}`,
      'create',
      newItem.id
    );

    return newItem;
  };

  return {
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
  };
}
