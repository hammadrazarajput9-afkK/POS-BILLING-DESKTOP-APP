import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Search,
  Plus,
  Smartphone,
  Package,
  ChevronRight,
  ArrowLeft,
  Camera,
  LayoutGrid,
  List,
  Eye,
  EyeOff,
  Edit2,
  Wrench,
  ShieldCheck,
  User,
  Phone,
  FileText,
  ZoomIn,
  MessageCircle,
  CreditCard,
  Users,
} from 'lucide-react';
import { InventoryItem, MobileVariant, ShopSettings, SupplierPurchase, ImeiRecord, SaleRecord, SalesReturnRecord } from '../types';
import { smartFilterAndSort } from '../utils/smartSearch';
import { UsedReceiptModal } from './UsedReceiptModal';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import {
  extractItemImeis,
  isUsedCategory,
  lookupCodeInSoftwareRecords,
  playErrorAlertFeedback,
} from '../utils/imeiManager';
import { useToast } from './Toast';
import { formatPhoneNumberForWhatsApp } from '../utils/whatsappInvoice';

interface UsedMobilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  inventory: InventoryItem[];
  categories?: string[];
  settings: ShopSettings;
  supplierPurchases?: SupplierPurchase[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
  isAdmin?: boolean;
  permissions?: import('../types').RolePermissions;
  onOpenAddUsedStock: () => void;
  onEditStockItem: (item: InventoryItem) => void;
}

const isUsedMobileItem = (item: InventoryItem): boolean => {
  if (isUsedCategory(item.category)) return true;
  const name = (item.name || '').toLowerCase();
  return name.includes('used') || name.includes('second hand');
};

const getItemCondition = (item: InventoryItem, variant?: MobileVariant): string => {
  if (variant?.condition && variant.condition.trim()) return variant.condition.trim();
  if (item.condition && item.condition.trim()) return item.condition.trim();
  if (!variant) {
    const varCond = item.variants?.find(v => v.condition && v.condition.trim())?.condition?.trim();
    if (varCond) return varCond;
  }
  return '';
};

const isRepairableEntry = (item: InventoryItem, variant?: MobileVariant): boolean => {
  const cond = getItemCondition(item, variant).toLowerCase();
  const note = (variant ? variant.note || item.note || '' : item.note || '').toLowerCase();
  if (cond === 'repairable' || note.includes('repairable')) return true;
  if (!variant) {
    return (item.variants || []).some(
      v => (v.condition || '').toLowerCase() === 'repairable' || (v.note || '').toLowerCase().includes('repairable')
    );
  }
  return false;
};

interface UsedDisplayEntry {
  entryKey: string;
  item: InventoryItem;
  variant?: MobileVariant;
  variantIdx?: number;
  costPrice: number;
  salePrice: number;
  qty: number;
  condition: string;
  repairable: boolean;
  specs: string;
  imeis: string[];
}

const buildUsedDisplayEntries = (items: InventoryItem[]): UsedDisplayEntry[] => {
  const entries: UsedDisplayEntry[] = [];
  for (const item of items) {
    const vars = item.variants || [];
    if (vars.length > 1) {
      const hasActiveVar = vars.some(v => (Number(v.qty) || 0) > 0);
      vars.forEach((v, idx) => {
        const vQty = Math.max(0, Number(v.qty) || 0);
        if (hasActiveVar && vQty <= 0) return;
        const vCost =
          v.costPrice !== '' && v.costPrice !== undefined && Number(v.costPrice) > 0
            ? Number(v.costPrice)
            : Number(item.costPrice) || 0;
        const vSale =
          v.salePrice !== '' && v.salePrice !== undefined && Number(v.salePrice) > 0
            ? Number(v.salePrice)
            : Number(item.salePrice) || 0;
        const cond = getItemCondition(item, v);
        entries.push({
          entryKey: `${item.id}:::${v.id || idx}`,
          item,
          variant: v,
          variantIdx: idx,
          costPrice: vCost,
          salePrice: vSale,
          qty: vQty,
          condition: cond,
          repairable: isRepairableEntry(item, v),
          specs: [v.ram || item.ram, v.storage || item.storage, v.color || item.color].filter(Boolean).join(' • '),
          imeis: (v.imeis || []).map(s => s.trim()).filter(Boolean),
        });
      });
    } else {
      const singleVar = vars.length === 1 ? vars[0] : undefined;
      const cond = getItemCondition(item, singleVar);
      const vCost =
        singleVar && singleVar.costPrice !== '' && singleVar.costPrice !== undefined && Number(singleVar.costPrice) > 0
          ? Number(singleVar.costPrice)
          : Number(item.costPrice) || 0;
      const vSale =
        singleVar && singleVar.salePrice !== '' && singleVar.salePrice !== undefined && Number(singleVar.salePrice) > 0
          ? Number(singleVar.salePrice)
          : Number(item.salePrice) || 0;
      const singleImeis = singleVar
        ? (singleVar.imeis || []).map(s => s.trim()).filter(Boolean)
        : extractItemImeis(item);
      entries.push({
        entryKey: item.id,
        item,
        variant: singleVar,
        costPrice: vCost,
        salePrice: vSale,
        qty: Math.max(0, Number(item.qty) || 0),
        condition: cond,
        repairable: isRepairableEntry(item, singleVar),
        specs: [
          singleVar?.ram || item.ram,
          singleVar?.storage || item.storage,
          singleVar?.color || item.color,
        ]
          .filter(Boolean)
          .join(' • '),
        imeis: singleImeis.length > 0 ? singleImeis : extractItemImeis(item),
      });
    }
  }
  return entries;
};

export const UsedMobilesModal: React.FC<UsedMobilesModalProps> = ({
  isOpen,
  onClose,
  inventory = [],
  categories = [],
  settings,
  supplierPurchases = [],
  imeiRecords = [],
  sales = [],
  salesReturns = [],
  isAdmin = true,
  permissions,
  onOpenAddUsedStock,
  onEditStockItem,
}) => {
  const { showToast } = useToast();
  const canViewProfitAndTotals = permissions?.canViewCostAndProfit ?? isAdmin;
  const canEdit = permissions?.canEditInventory ?? true;
  const canAddUsedMobile = permissions?.canAddUsedMobile ?? canEdit;
  const canViewUsedCustomers = permissions?.canViewUsedCustomers ?? true;
  const canPrintOrShareInvoice = permissions?.canPrintOrShareInvoice ?? true;
  const [search, setSearch] = useState('');
  const scanDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (scanDebounceRef.current) clearTimeout(scanDebounceRef.current);
  }, []);
  const [subTab, setSubTab] = useState<'all' | 'customers' | 'repairable' | 'low' | 'archived'>('all');
  useEffect(() => {
    if (!canViewUsedCustomers && subTab === 'customers') {
      setSubTab('all');
    }
  }, [canViewUsedCustomers, subTab]);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [hideValuation, setHideValuation] = useState(false);
  const [isCameraScannerOpen, setIsCameraScannerOpen] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<{
    item: InventoryItem;
    variant?: MobileVariant;
  } | null>(null);
  const [zoomCustomer, setZoomCustomer] = useState<{
    image: string;
    name: string;
    phone?: string;
    cnic?: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setZoomCustomer(null);
      return;
    }
    const handleHardwareBack = (e: Event) => {
      if (isCameraScannerOpen || selectedReceipt) return;
      if (zoomCustomer) {
        e.preventDefault();
        setZoomCustomer(null);
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [isOpen, isCameraScannerOpen, selectedReceipt, zoomCustomer, onClose]);

  const allUsedItems = useMemo(() => {
    return (inventory || []).filter(isUsedMobileItem);
  }, [inventory]);

  const activeUsedItems = useMemo(() => {
    return allUsedItems.filter(i => i.status !== 'ARCHIVED');
  }, [allUsedItems]);

  const activeUsedEntries = useMemo(() => {
    return buildUsedDisplayEntries(activeUsedItems);
  }, [activeUsedItems]);

  const archivedUsedEntries = useMemo(() => {
    return buildUsedDisplayEntries(allUsedItems.filter(i => i.status === 'ARCHIVED'));
  }, [allUsedItems]);

  const repairableCount = useMemo(() => {
    return activeUsedEntries.filter(e => e.qty > 0 && e.repairable).length;
  }, [activeUsedEntries]);

  const lowStockCount = useMemo(() => {
    return activeUsedEntries.filter(e => e.qty <= 1).length;
  }, [activeUsedEntries]);

  const archivedCount = archivedUsedEntries.length;

  const usedCategoryList = useMemo(() => {
    const map = new Map<string, string>();
    const normalizeKey = (s?: string) =>
      String(s || '')
        .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
        .replace(/[\s\u00A0]+/g, ' ')
        .trim()
        .toLowerCase();
    const cleanLabel = (s?: string) =>
      String(s || '')
        .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
        .replace(/[\s\u00A0]+/g, ' ')
        .trim();

    categories.forEach(c => {
      if (isUsedCategory(c)) {
        const cleaned = cleanLabel(c);
        const key = normalizeKey(cleaned);
        if (cleaned && !map.has(key)) map.set(key, cleaned);
      }
    });
    allUsedItems.forEach(i => {
      if (i.category) {
        const cleaned = cleanLabel(i.category);
        const key = normalizeKey(cleaned);
        if (cleaned && !map.has(key)) map.set(key, cleaned);
      }
    });
    return Array.from(map.values());
  }, [categories, allUsedItems]);

  // Top KPI totals across active used stock
  const metrics = useMemo(() => {
    let totalCost = 0;
    let totalSale = 0;
    let totalPcs = 0;

    for (const item of activeUsedItems) {
      if (item.variants && item.variants.length > 0) {
        const varQtySum = item.variants.reduce((s, v) => s + Math.max(0, Number(v.qty) || 0), 0);
        if (varQtySum > 0) {
          totalCost += item.variants.reduce((s, v) => {
            const vCost =
              v.costPrice !== '' && v.costPrice !== undefined && Number(v.costPrice) > 0
                ? Number(v.costPrice)
                : Number(item.costPrice) || 0;
            return s + vCost * Math.max(0, Number(v.qty) || 0);
          }, 0);
          totalSale += item.variants.reduce((s, v) => {
            const vSale =
              v.salePrice !== '' && v.salePrice !== undefined && Number(v.salePrice) > 0
                ? Number(v.salePrice)
                : Number(item.salePrice) || 0;
            return s + vSale * Math.max(0, Number(v.qty) || 0);
          }, 0);
          totalPcs += varQtySum;
          continue;
        }
      }
      const q = Math.max(0, Number(item.qty) || 0);
      totalCost += (Number(item.costPrice) || 0) * q;
      totalSale += (Number(item.salePrice) || 0) * q;
      totalPcs += q;
    }

    const margin = totalSale - totalCost;
    return { totalCost, totalSale, margin, totalPcs };
  }, [activeUsedItems]);

  const allUsedEntries = useMemo(() => {
    return buildUsedDisplayEntries(allUsedItems);
  }, [allUsedItems]);

  interface UsedCustomerGroup {
    key: string;
    name: string;
    phone: string;
    cnic: string;
    photo: string;
    latestDate: string;
    totalPaid: number;
    totalPcs: number;
    entries: UsedDisplayEntry[];
  }

  const customerDirectory = useMemo<UsedCustomerGroup[]>(() => {
    const groups = new Map<string, UsedCustomerGroup>();

    for (const entry of allUsedEntries) {
      const { item, variant, costPrice, qty } = entry;
      const rawName = (variant?.purchasedFrom || item.purchasedFrom || '').trim();
      const rawPhone = (variant?.purchasedPhone || item.purchasedPhone || '').trim();
      const rawCnic = (variant?.purchasedCnic || item.purchasedCnic || '').trim();
      const rawPhoto = variant?.purchasedCustomerImage || item.purchasedCustomerImage || '';
      const phoneDigits = rawPhone.replace(/\D/g, '');
      const normalizedPhoneKey = phoneDigits.length >= 7 ? phoneDigits.slice(-10) : phoneDigits;

      const groupKey = normalizedPhoneKey
        ? `phone:${normalizedPhoneKey}`
        : rawName
        ? `name:${rawName.toLowerCase()}`
        : `walkin:${item.id}`;

      const itemDate = variant?.purchasedAt || item.createdAt || new Date().toISOString();
      const unitQty = Math.max(1, qty || 1);
      const entryPaid = (Number(costPrice) || 0) * unitQty;

      const existing = groups.get(groupKey);
      if (!existing) {
        groups.set(groupKey, {
          key: groupKey,
          name: rawName || 'Walk-in Customer',
          phone: rawPhone,
          cnic: rawCnic,
          photo: rawPhoto,
          latestDate: itemDate,
          totalPaid: entryPaid,
          totalPcs: unitQty,
          entries: [entry],
        });
      } else {
        if (!existing.name || existing.name === 'Walk-in Customer') {
          if (rawName) existing.name = rawName;
        }
        if (!existing.phone && rawPhone) existing.phone = rawPhone;
        if (!existing.cnic && rawCnic) existing.cnic = rawCnic;
        if (!existing.photo && rawPhoto) existing.photo = rawPhoto;
        if (new Date(itemDate).getTime() > new Date(existing.latestDate).getTime()) {
          existing.latestDate = itemDate;
          if (rawPhoto) existing.photo = rawPhoto;
        }
        existing.totalPaid += entryPaid;
        existing.totalPcs += unitQty;
        existing.entries.push(entry);
      }
    }

    return Array.from(groups.values()).sort(
      (a, b) => new Date(b.latestDate).getTime() - new Date(a.latestDate).getTime()
    );
  }, [allUsedEntries]);

  const normUsedCat = (s?: string) =>
    String(s || '')
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
      .replace(/[\s\u00A0]+/g, ' ')
      .trim()
      .toLowerCase();

  const filteredCustomerGroups = useMemo(() => {
    const filterKey = normUsedCat(categoryFilter);
    const base =
      categoryFilter === 'ALL'
        ? customerDirectory
        : customerDirectory
            .map(group => {
              const matchingEntries = group.entries.filter(
                e => normUsedCat(e.item.category) === filterKey
              );
              if (matchingEntries.length === 0) return null;
              return {
                ...group,
                entries: matchingEntries,
                totalPcs: matchingEntries.reduce((s, e) => s + Math.max(1, e.qty || 1), 0),
                totalPaid: matchingEntries.reduce(
                  (s, e) => s + (Number(e.costPrice) || 0) * Math.max(1, e.qty || 1),
                  0
                ),
              };
            })
            .filter((g): g is UsedCustomerGroup => g !== null);

    if (!search.trim()) return base;

    return smartFilterAndSort(base, search, group => ({
      primary: [
        group.name,
        group.phone,
        group.cnic,
        ...group.entries.map(e => e.item.name),
      ],
      secondary: [
        ...group.entries.map(e => e.specs),
        ...group.entries.map(e => e.condition),
        ...group.entries.flatMap(e => e.imeis),
      ],
    }));
  }, [customerDirectory, categoryFilter, search]);

  const filteredEntries = useMemo(() => {
    const source = subTab === 'archived' ? archivedUsedEntries : activeUsedEntries;
    const filterKey = normUsedCat(categoryFilter);
    const base = source.filter(entry => {
      if (subTab === 'repairable' && !entry.repairable) return false;
      if (subTab === 'low' && entry.qty > 1) return false;

      if (
        categoryFilter !== 'ALL' &&
        normUsedCat(entry.item.category) !== filterKey
      ) {
        return false;
      }
      return true;
    });

    const sortInStockFirst = (list: UsedDisplayEntry[]) =>
      [...list].sort((a, b) => {
        const aSold = a.qty > 0 ? 0 : 1;
        const bSold = b.qty > 0 ? 0 : 1;
        if (aSold !== bSold) return aSold - bSold;
        return 0;
      });

    if (!search.trim()) {
      return [...base].sort((a, b) => {
        const aSold = a.qty > 0 ? 0 : 1;
        const bSold = b.qty > 0 ? 0 : 1;
        if (aSold !== bSold) return aSold - bSold;
        return new Date(b.item.createdAt || 0).getTime() - new Date(a.item.createdAt || 0).getTime();
      });
    }

    const searched = smartFilterAndSort(base, search, entry => ({
      primary: [
        entry.item.name,
        entry.item.category,
        entry.condition,
        entry.specs,
        ...(canViewUsedCustomers
          ? [
              entry.variant?.purchasedFrom || entry.item.purchasedFrom,
              entry.variant?.purchasedPhone || entry.item.purchasedPhone,
              entry.variant?.purchasedCnic || entry.item.purchasedCnic,
            ]
          : []),
      ],
      secondary: [entry.item.barcode, entry.variant?.note, entry.item.note, ...entry.imeis],
    }));

    return sortInStockFirst(searched);
  }, [subTab, archivedUsedEntries, activeUsedEntries, categoryFilter, search, canViewUsedCustomers]);

  if (!isOpen) return null;

  const currency = settings.currency || 'Rs';

  return (
    <div className="fixed inset-0 z-50 bg-[var(--theme-app-bg,#f4f7fb)] flex flex-col overflow-hidden animate-tab-enter">
      {/* Ambient Liquid Mesh & Color Blobs behind full-screen sheet */}
      <div className="ios-liquid-canvas print:hidden" aria-hidden="true">
        <div
          className="ios-liquid-orb-a absolute -top-24 -left-20 w-72 h-72 rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(125,211,252,0.28) 0%, transparent 72%)' }}
        />
        <div
          className="ios-liquid-orb-b absolute top-1/3 -right-24 w-80 h-80 rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(165,180,252,0.24) 0%, transparent 72%)' }}
        />
        <div
          className="ios-liquid-orb-c absolute -bottom-24 left-1/4 w-72 h-72 rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(103,232,249,0.22) 0%, transparent 72%)' }}
        />
      </div>

      {/* Main Scrollable Container matching InventoryTab layout */}
      <div className="relative z-10 flex-1 overflow-y-auto px-2.5 sm:px-6 pt-[calc(env(safe-area-inset-top,0px)+0.625rem)] sm:pt-2.5 pb-24 max-w-7xl w-full mx-auto space-y-3">
        {/* Top Blue Header + Overlapping Summary Card (iOS Liquid Glass) */}
        <div>
          <div className="ios-liquid-banner-blue ios-liquid-sheen-layer text-white rounded-2xl pt-3.5 pb-11 px-3.5 sm:px-5">
            {/* Row 1: Back + Title + Add Used Mobile CTA */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="w-8 h-8 -ml-1 rounded-full hover:bg-white/15 flex items-center justify-center transition cursor-pointer shrink-0"
                  aria-label="Back to home"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="min-w-0">
                  <h2 className="text-lg sm:text-xl font-extrabold tracking-tight truncate flex items-center gap-2">
                    <Smartphone className="w-5 h-5 shrink-0 hidden sm:inline" />
                    Used Mobiles Stock
                  </h2>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {canAddUsedMobile && (
                  <button
                    type="button"
                    onClick={onOpenAddUsedStock}
                    className="px-3 py-1.5 rounded-full bg-white text-blue-700 hover:bg-blue-50 text-[11px] font-black shadow-xs transition cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Used Mobile</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Row 2: Clean Underline Sub-Tabs */}
            <div className="mt-3.5 flex items-center gap-5 sm:gap-6 border-b border-white/15 overflow-x-auto no-scrollbar">
              {([
                { id: 'all', label: `All Used (${activeUsedEntries.length})` },
                ...(canViewUsedCustomers
                  ? [{ id: 'customers' as const, label: `Customers & Receipts (${customerDirectory.length})` }]
                  : []),
                { id: 'repairable', label: `Repairable (${repairableCount})` },
                { id: 'low', label: `Low Stock (${lowStockCount})` },
                { id: 'archived', label: `Archived (${archivedCount})` },
              ] as const).map(tab => {
                const active = subTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSubTab(tab.id)}
                    className={`pb-2.5 text-[13px] font-bold transition relative cursor-pointer whitespace-nowrap shrink-0 ${
                      active ? 'text-white' : 'text-blue-100/80 hover:text-white'
                    }`}
                  >
                    {tab.label}
                    {active && (
                      <span className="absolute left-0 right-0 bottom-0 h-[3px] rounded-full bg-sky-300" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Overlapping Frosted Valuation Card (Total Cost, Total Sale, Margin, Total Pcs) */}
          <div className="-mt-8 mx-2 sm:mx-4 ios-liquid-surface rounded-2xl px-3.5 py-3 relative z-10">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              {canViewProfitAndTotals ? (
                <button
                  type="button"
                  onClick={() => setHideValuation(prev => !prev)}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-700 flex items-center gap-1 cursor-pointer"
                >
                  {hideValuation ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>{hideValuation ? 'Show Valuation' : 'Hide Valuation'}</span>
                </button>
              ) : (
                <span className="text-[11px] font-medium text-slate-500">Used Stock Overview</span>
              )}

              <span className="text-[11px] font-bold text-blue-600 tabular-nums">
                {metrics.totalPcs.toLocaleString()} Pcs · {activeUsedEntries.length} Entries
              </span>
            </div>

            {canViewProfitAndTotals ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1 text-center">
                <div className="bg-slate-50/80 border border-slate-200/70 rounded-xl py-2 px-2">
                  <p className="text-sm sm:text-lg font-extrabold text-slate-900 tabular-nums leading-tight">
                    {hideValuation
                      ? `${currency} •••••`
                      : `${currency} ${metrics.totalCost.toLocaleString()}`}
                  </p>
                  <p className="text-[10px] font-bold text-slate-500 uppercase mt-0.5">Total Cost</p>
                </div>

                <div className="bg-emerald-50/70 border border-emerald-200/70 rounded-xl py-2 px-2">
                  <p className="text-sm sm:text-lg font-extrabold text-emerald-700 tabular-nums leading-tight">
                    {hideValuation
                      ? `${currency} •••••`
                      : `${currency} ${metrics.totalSale.toLocaleString()}`}
                  </p>
                  <p className="text-[10px] font-bold text-emerald-600 uppercase mt-0.5">Total Sale</p>
                </div>

                <div className="bg-blue-50/70 border border-blue-200/70 rounded-xl py-2 px-2">
                  <p className="text-sm sm:text-lg font-extrabold text-blue-700 tabular-nums leading-tight">
                    {hideValuation
                      ? `${currency} •••••`
                      : `${metrics.margin >= 0 ? '+' : ''}${currency} ${metrics.margin.toLocaleString()}`}
                  </p>
                  <p className="text-[10px] font-bold text-blue-600 uppercase mt-0.5">Est. Margin</p>
                </div>

                <div className="bg-purple-50/70 border border-purple-200/70 rounded-xl py-2 px-2">
                  <p className="text-sm sm:text-lg font-extrabold text-purple-700 tabular-nums leading-tight">
                    {metrics.totalPcs.toLocaleString()} Pcs
                  </p>
                  <p className="text-[10px] font-bold text-purple-600 uppercase mt-0.5">Total Pcs</p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 py-1 text-center">
                <div>
                  <p className="text-lg font-extrabold text-blue-600 tabular-nums">
                    {metrics.totalPcs.toLocaleString()} Pcs
                  </p>
                  <p className="text-[11px] text-slate-500">Total Used Stock</p>
                </div>
                <div>
                  <p className="text-lg font-extrabold text-purple-600 tabular-nums">
                    {activeUsedEntries.length.toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">Active Entries</p>
                </div>
                <div>
                  <p className="text-lg font-extrabold text-slate-800 tabular-nums">
                    {customerDirectory.length.toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">Seller Parties</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Smart Search + Camera Scan + Cards/Table Switcher */}
        <div className="flex items-center gap-2 px-0.5">
          <div className="relative flex-1 flex items-center">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={e => {
                const nextVal = e.target.value;
                if (scanDebounceRef.current) {
                  clearTimeout(scanDebounceRef.current);
                  scanDebounceRef.current = null;
                }
                setSearch(nextVal);
                const trimmed = nextVal.trim();
                if (/^\d{15,17}$/.test(trimmed)) {
                  scanDebounceRef.current = setTimeout(() => {
                    scanDebounceRef.current = null;
                    const lookup = lookupCodeInSoftwareRecords({
                      code: trimmed,
                      inventory,
                      imeiRecords,
                      sales,
                      supplierPurchases,
                      salesReturns,
                    });
                    if (!lookup.exists) {
                      playErrorAlertFeedback();
                      showToast(`Yeh IMEI (${trimmed}) hamare record mein nahi hai!`, 'error');
                      setSearch('');
                    }
                  }, 160);
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  if (scanDebounceRef.current) {
                    clearTimeout(scanDebounceRef.current);
                    scanDebounceRef.current = null;
                  }
                  const trimmed = e.currentTarget.value.trim();
                  if (trimmed && /^\d{8,17}$/.test(trimmed)) {
                    const lookup = lookupCodeInSoftwareRecords({
                      code: trimmed,
                      inventory,
                      imeiRecords,
                      sales,
                      supplierPurchases,
                      salesReturns,
                    });
                    if (!lookup.exists) {
                      e.preventDefault();
                      playErrorAlertFeedback();
                      showToast(`Yeh IMEI / Code (${trimmed}) hamare record mein nahi hai!`, 'error');
                      setSearch('');
                    }
                  }
                }
              }}
              placeholder="Search Customer Name, Phone, Model, IMEI, Condition..."
              className="w-full pl-9 pr-20 h-10 ios-liquid-chip rounded-xl text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 transition"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                  title="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsCameraScannerOpen(true)}
                className="h-7 px-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg flex items-center gap-1 text-[11px] font-bold cursor-pointer transition whitespace-nowrap"
                title="Scan Barcode / IMEI"
              >
                <Camera className="w-3.5 h-3.5" />
                <span className="hidden xs:inline">Scan</span>
              </button>
            </div>
          </div>

          {subTab !== 'customers' && (
            <div className="h-10 ios-liquid-chip p-1 rounded-xl inline-flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`h-8 px-2.5 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  viewMode === 'grid' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Cards</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`h-8 px-2.5 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  viewMode === 'table' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Table</span>
              </button>
            </div>
          )}
        </div>

        {/* Used Category Filter Strip */}
        {usedCategoryList.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar touch-pan-x px-0.5">
            <button
              type="button"
              onClick={() => setCategoryFilter('ALL')}
              className={`shrink-0 px-3 py-1.5 rounded-xl border text-left transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                categoryFilter === 'ALL'
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'ios-liquid-chip text-slate-700 hover:bg-white/90'
              }`}
            >
              <span className="text-[11px] font-extrabold">All Used</span>
              <span className={`text-[10px] font-bold tabular-nums ${categoryFilter === 'ALL' ? 'text-blue-100' : 'text-slate-400'}`}>
                {activeUsedEntries.length}
              </span>
            </button>
            {usedCategoryList.map(cat => {
              const count = activeUsedEntries.filter(e => (e.item.category || '').toLowerCase() === cat.toLowerCase()).length;
              const isActive = categoryFilter.toLowerCase() === cat.toLowerCase();
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(isActive ? 'ALL' : cat)}
                  className={`shrink-0 px-3 py-1.5 rounded-xl border text-left transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : 'ios-liquid-chip text-slate-700 hover:bg-white/90'
                  }`}
                >
                  <span className="text-[11px] font-extrabold">{cat}</span>
                  <span className={`text-[10px] font-bold tabular-nums ${isActive ? 'text-blue-100' : 'text-slate-400'}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Customers & Receipts Directory Tab OR Inventory Content (Grid Cards / Table) */}
        {subTab === 'customers' ? (
          filteredCustomerGroups.length === 0 ? (
            <div className="ios-liquid-surface rounded-2xl text-center py-14 px-4 space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center mx-auto">
                <Users className="w-7 h-7" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">No Used Purchase Customers Yet</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                When you purchase a used mobile using "+ Add Used Mobile", the customer photo, phone number, CNIC, and receipt slip will appear here automatically.
              </p>
              {canAddUsedMobile && (
                <button
                  type="button"
                  onClick={onOpenAddUsedStock}
                  className="mt-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Add Used Mobile
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredCustomerGroups.map(group => {
                const waNumber = formatPhoneNumberForWhatsApp(group.phone);

                return (
                  <div
                    key={group.key}
                    className="ios-liquid-surface rounded-2xl p-3.5 space-y-3 border border-slate-200/80"
                  >
                    {/* Customer Header Row */}
                    <div className="flex items-start gap-3">
                      {group.photo ? (
                        <button
                          type="button"
                          onClick={() =>
                            setZoomCustomer({
                              image: group.photo,
                              name: group.name,
                              phone: group.phone,
                              cnic: group.cnic,
                            })
                          }
                          className="relative w-14 h-14 rounded-2xl overflow-hidden border border-purple-200 bg-slate-100 shrink-0 group cursor-pointer shadow-xs"
                          title="Tap to view Customer Picture"
                        >
                          <img
                            src={group.photo}
                            alt={group.name}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                          <span className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition">
                            <ZoomIn className="w-4 h-4" />
                          </span>
                        </button>
                      ) : (
                        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-purple-100 to-indigo-100 border border-purple-200 text-purple-700 flex items-center justify-center font-black text-lg shrink-0">
                          {group.name.charAt(0).toUpperCase()}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-sm font-black text-slate-900 truncate">
                              {group.name}
                            </h3>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600 mt-0.5">
                              {group.phone ? (
                                <span className="inline-flex items-center gap-1 font-bold text-slate-700 tabular-nums">
                                  <Phone className="w-3 h-3 text-blue-600 shrink-0" />
                                  {group.phone}
                                </span>
                              ) : (
                                <span className="text-slate-400">No phone saved</span>
                              )}
                              {group.cnic && (
                                <span className="inline-flex items-center gap-1 text-slate-500 tabular-nums">
                                  <CreditCard className="w-3 h-3 text-slate-400 shrink-0" />
                                  {group.cnic}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-right shrink-0 tabular-nums">
                            {canViewProfitAndTotals && (
                              <span className="block text-xs font-black text-slate-900">
                                {hideValuation
                                  ? `${currency} ••••`
                                  : `${currency} ${group.totalPaid.toLocaleString()}`}
                              </span>
                            )}
                            <span className="text-[10px] font-semibold text-slate-500">
                              {group.entries.length} {group.entries.length === 1 ? 'Receipt' : 'Receipts'} · {group.totalPcs} Pcs
                            </span>
                          </div>
                        </div>

                        {/* Quick Call & WhatsApp Buttons */}
                        {group.phone && (
                          <div className="flex items-center gap-1.5 mt-2">
                            <a
                              href={`tel:${group.phone.replace(/\s+/g, '')}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-bold transition"
                            >
                              <Phone className="w-3 h-3" /> Call
                            </a>
                            {waNumber && (
                              <a
                                href={`https://wa.me/${waNumber}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold transition"
                              >
                                <MessageCircle className="w-3 h-3" /> WhatsApp
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Purchased Devices & Purchase Slips List */}
                    <div className="space-y-1.5 pt-2 border-t border-slate-200/70">
                      {group.entries.map(entry => {
                        const { item, variant, costPrice, qty, condition, specs, imeis } = entry;
                        const purchaseDateStr = new Date(item.createdAt || Date.now()).toLocaleDateString('en-PK', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        });
                        const isSoldOrArchived = item.status === 'ARCHIVED' || qty <= 0;

                        return (
                          <div
                            key={entry.entryKey}
                            onClick={() => setSelectedReceipt({ item, variant })}
                            className="flex items-center justify-between gap-2.5 p-2 rounded-xl bg-white/85 hover:bg-blue-50/70 border border-slate-200/70 cursor-pointer transition"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              {item.image ? (
                                <img
                                  src={item.image}
                                  alt={item.name}
                                  className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                                  <Smartphone className="w-4 h-4" />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-xs font-extrabold text-slate-900 truncate">
                                    {item.name}
                                  </span>
                                  <span className="text-[10px] font-bold text-slate-500 shrink-0">
                                    · {isSoldOrArchived ? 'Sold/Arch' : `${qty} in stock`}
                                  </span>
                                </div>
                                <div className="text-[10.5px] text-slate-500 truncate tabular-nums">
                                  {[
                                    specs,
                                    condition,
                                    imeis[0] ? `IMEI ${imeis[0].slice(-6)}` : '',
                                    purchaseDateStr,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <div className="text-right tabular-nums mr-1">
                                <span className="block text-[11px] font-black text-slate-800">
                                  {canViewProfitAndTotals && hideValuation
                                    ? 'Cost: ••••'
                                    : `Cost: ${currency} ${costPrice.toLocaleString()}`}
                                </span>
                                <span className="block text-[10px] font-bold text-emerald-700">
                                  Sale: {currency} {entry.salePrice.toLocaleString()}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={e => {
                                  e.stopPropagation();
                                  setSelectedReceipt({ item, variant });
                                }}
                                className="px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer transition whitespace-nowrap"
                                title="View Purchase Receipt"
                              >
                                <FileText className="w-3 h-3" /> Receipt
                              </button>
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={e => {
                                    e.stopPropagation();
                                    onEditStockItem(item);
                                  }}
                                  className="p-1.5 rounded-lg bg-slate-100 hover:bg-amber-100 text-slate-600 hover:text-amber-800 cursor-pointer transition"
                                  title="Edit Details"
                                >
                                  <Edit2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredEntries.length === 0 ? (
          <div className="ios-liquid-surface rounded-2xl text-center py-14 px-4 space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
              <Smartphone className="w-7 h-7" />
            </div>
            <h3 className="text-base font-extrabold text-slate-900">No Used Mobiles Found</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Add used mobile stock using "+ Add Used Mobile" — it will automatically select your Used category with Condition grades.
            </p>
            {canAddUsedMobile && (
              <button
                type="button"
                onClick={onOpenAddUsedStock}
                className="mt-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Add Used Mobile
              </button>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredEntries.map(entry => {
              const { item, variant, variantIdx, costPrice, salePrice, qty, condition, repairable, specs, imeis } = entry;

              return (
                <div
                  key={entry.entryKey}
                  onClick={() => setSelectedReceipt({ item, variant })}
                  className={`ios-liquid-tile rounded-2xl p-3.5 cursor-pointer flex flex-col justify-between gap-2.5 ${
                    repairable
                      ? '!border-rose-300 hover:!border-rose-400'
                      : 'hover:!border-blue-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {item.image ? (
                      <img
                        src={item.image}
                        alt={item.name}
                        className="w-13 h-13 rounded-xl object-cover shrink-0 border border-slate-200"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-13 h-13 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                        <Package className="w-6 h-6" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="block text-sm font-black text-slate-900 truncate">
                          {item.name}
                          {variantIdx !== undefined && (
                            <span className="ml-1.5 text-[10px] font-bold text-slate-500">
                              #{variantIdx + 1}
                            </span>
                          )}
                        </span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              onEditStockItem(item);
                            }}
                            className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 flex items-center justify-center shrink-0 cursor-pointer transition"
                            title="Edit used mobile"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 mt-1 flex-wrap text-[10px] font-bold">
                        <span className="text-blue-700">
                          {item.category}
                        </span>
                        {condition && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span
                              className={`inline-flex items-center gap-1 ${
                                repairable ? 'text-rose-700' : 'text-amber-700'
                              }`}
                            >
                              {repairable ? <Wrench className="w-2.5 h-2.5" /> : <ShieldCheck className="w-2.5 h-2.5" />}
                              {condition}
                            </span>
                          </>
                        )}
                        {specs && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="text-slate-500 font-semibold truncate">{specs}</span>
                          </>
                        )}
                      </div>

                      {/* Seller Customer Photo + Name + Phone strip */}
                      {canViewUsedCustomers && (variant?.purchasedFrom || item.purchasedFrom || variant?.purchasedPhone || item.purchasedPhone || variant?.purchasedCustomerImage || item.purchasedCustomerImage) && (() => {
                        const sellerPhoto = variant?.purchasedCustomerImage || item.purchasedCustomerImage;
                        const sellerName = variant?.purchasedFrom || item.purchasedFrom || 'Seller Customer';
                        const sellerPhone = variant?.purchasedPhone || item.purchasedPhone;
                        const sellerCnic = variant?.purchasedCnic || item.purchasedCnic;
                        return (
                        <div className="mt-2 flex items-center gap-2 bg-purple-50/70 border border-purple-200/70 rounded-xl px-2 py-1.5">
                          {sellerPhoto ? (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setZoomCustomer({
                                  image: sellerPhoto,
                                  name: sellerName,
                                  phone: sellerPhone,
                                  cnic: sellerCnic,
                                });
                              }}
                              className="w-7 h-7 rounded-lg overflow-hidden border border-purple-200 shrink-0 cursor-pointer"
                              title="Tap to view Customer Picture"
                            >
                              <img
                                src={sellerPhoto}
                                alt={sellerName}
                                className="w-full h-full object-cover"
                                referrerPolicy="no-referrer"
                              />
                            </button>
                          ) : (
                            <div className="w-6 h-6 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center shrink-0">
                              <User className="w-3.5 h-3.5" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1 text-[10.5px]">
                            <span className="font-bold text-slate-800 block truncate">
                              {sellerName}
                            </span>
                            {sellerPhone && (
                              <span className="text-slate-500 font-semibold tabular-nums block truncate">
                                {sellerPhone}
                              </span>
                            )}
                          </div>
                        </div>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 tabular-nums">
                    <div>
                      <span className="text-[10px] text-slate-400 block font-semibold">Cost Price</span>
                      <span className="text-xs font-extrabold text-slate-800">
                        {canViewProfitAndTotals && hideValuation ? '••••' : `${currency} ${costPrice.toLocaleString()}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-emerald-600 block font-semibold">Sale Price</span>
                      <span className="text-xs font-black text-emerald-700">
                        {currency} {salePrice.toLocaleString()}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-blue-600 block font-semibold">Stock</span>
                      <span className="text-xs font-black text-blue-700">
                        {qty} Pcs
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-bold text-blue-600 pt-0.5">
                    <span className="truncate text-slate-500 font-medium tabular-nums">
                      {imeis.length > 0 ? `IMEI: ${imeis[0]}${imeis.length > 1 ? ` +${imeis.length - 1}` : ''}` : 'Tap to open Receipt Slip'}
                    </span>
                    <span className="inline-flex items-center gap-0.5 shrink-0">
                      Receipt <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="ios-liquid-surface rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold uppercase text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3">Mobile</th>
                    <th className="py-2.5 px-3">Customer</th>
                    <th className="py-2.5 px-3">Condition</th>
                    <th className="py-2.5 px-3 text-right">Cost</th>
                    <th className="py-2.5 px-3 text-right">Sale</th>
                    <th className="py-2.5 px-3 text-right">Qty</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {filteredEntries.map(entry => {
                    const { item, variant, variantIdx, costPrice, salePrice, qty, condition, repairable, specs, imeis } = entry;
                    return (
                      <tr
                        key={entry.entryKey}
                        onClick={() => setSelectedReceipt({ item, variant })}
                        className="hover:bg-blue-50/40 cursor-pointer transition"
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-extrabold text-slate-900">
                            {item.name}
                            {variantIdx !== undefined ? ` #${variantIdx + 1}` : ''}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate max-w-[200px]">
                            {[specs || item.category, imeis[0] ? `#${imeis[0].slice(-6)}` : ''].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          {canViewUsedCustomers ? (() => {
                            const sellerPhoto = variant?.purchasedCustomerImage || item.purchasedCustomerImage;
                            const sellerName = variant?.purchasedFrom || item.purchasedFrom;
                            const sellerPhone = variant?.purchasedPhone || item.purchasedPhone;
                            const sellerCnic = variant?.purchasedCnic || item.purchasedCnic;
                            return (
                              <div className="flex items-center gap-2">
                                {sellerPhoto ? (
                                  <button
                                    type="button"
                                    onClick={e => {
                                      e.stopPropagation();
                                      setZoomCustomer({
                                        image: sellerPhoto,
                                        name: sellerName || 'Customer',
                                        phone: sellerPhone,
                                        cnic: sellerCnic,
                                      });
                                    }}
                                    className="w-7 h-7 rounded-lg overflow-hidden border border-purple-200 shrink-0 cursor-pointer"
                                    title="View Customer Photo"
                                  >
                                    <img
                                      src={sellerPhoto}
                                      alt={sellerName || 'Customer'}
                                      className="w-full h-full object-cover"
                                      referrerPolicy="no-referrer"
                                    />
                                  </button>
                                ) : null}
                                <div className="min-w-0">
                                  <span className="font-bold text-slate-800 block truncate max-w-[140px]">
                                    {sellerName || '—'}
                                  </span>
                                  {sellerPhone && (
                                    <span className="text-[10px] text-slate-500 block">{sellerPhone}</span>
                                  )}
                                </div>
                              </div>
                            );
                          })() : (
                            <span className="text-[10px] text-slate-400">Restricted</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          {condition ? (
                            <span
                              className={`text-[10px] font-bold ${
                                repairable ? 'text-rose-700' : 'text-amber-700'
                              }`}
                            >
                              {condition}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-slate-700">
                          {canViewProfitAndTotals && hideValuation ? '••••' : `${currency} ${costPrice.toLocaleString()}`}
                        </td>
                        <td className="py-2.5 px-3 text-right font-extrabold text-emerald-700">
                          {currency} {salePrice.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-black text-blue-700">
                          {qty}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {canEdit && (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                onEditStockItem(item);
                              }}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-blue-100 text-slate-600 hover:text-blue-700 cursor-pointer"
                              title="Edit"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Floating Bottom Blue Pill CTA */}
      {canAddUsedMobile && (
        <button
          type="button"
          onClick={onOpenAddUsedStock}
          className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] right-4 z-30 h-11 px-4 rounded-full bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-black text-xs tracking-wide uppercase shadow-lg shadow-blue-600/30 flex items-center gap-2 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>ADD USED MOBILE</span>
        </button>
      )}

      {/* Camera Scanner Modal */}
      <BarcodeScannerModal
        isOpen={isCameraScannerOpen}
        onClose={() => setIsCameraScannerOpen(false)}
        validateCode={code => {
          const lookup = lookupCodeInSoftwareRecords({
            code,
            inventory,
            imeiRecords,
            sales,
            supplierPurchases,
            salesReturns,
          });
          if (!lookup.exists) {
            return {
              valid: false,
              errorTitle: 'Record Mein Maujood Nahi',
              errorMessage: `Yeh IMEI / Code (${code}) hamare software record mein nahi hai!`,
            };
          }
          return true;
        }}
        onScan={code => {
          setSearch(code);
          showToast(`Searched IMEI/Code: ${code}`, 'success');
        }}
        title="Scan Used Mobile IMEI / Barcode"
      />

      {/* Customer Photo Zoom Lightbox */}
      {zoomCustomer && zoomCustomer.image && (
        <div
          onClick={() => setZoomCustomer(null)}
          className="fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="relative max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl border border-white/20"
          >
            <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100">
              <div className="min-w-0">
                <p className="text-xs font-black text-slate-900 truncate">{zoomCustomer.name}</p>
                <p className="text-[11px] font-semibold text-slate-500 tabular-nums truncate">
                  {[zoomCustomer.phone, zoomCustomer.cnic].filter(Boolean).join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomCustomer(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-900 flex items-center justify-center max-h-[70dvh]">
              <img
                src={zoomCustomer.image}
                alt={zoomCustomer.name}
                className="max-w-full max-h-[70dvh] object-contain"
                referrerPolicy="no-referrer"
              />
            </div>
          </div>
        </div>
      )}

      {/* Used Receipt Modal (Invoice style without sale price, with Share, Print, Edit) */}
      <UsedReceiptModal
        isOpen={Boolean(selectedReceipt)}
        onClose={() => setSelectedReceipt(null)}
        item={selectedReceipt?.item || null}
        variant={selectedReceipt?.variant || null}
        settings={settings}
        supplierPurchases={supplierPurchases}
        inventory={inventory}
        imeiRecords={imeiRecords}
        sales={sales}
        salesReturns={salesReturns}
        canViewCost={canViewProfitAndTotals}
        canViewUsedCustomers={canViewUsedCustomers}
        canPrintOrShareInvoice={canPrintOrShareInvoice}
        onEditItem={
          canEdit
            ? it => {
                setSelectedReceipt(null);
                onEditStockItem(it);
              }
            : undefined
        }
      />
    </div>
  );
};
