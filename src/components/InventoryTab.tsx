import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { InventoryItem, ItemCategory, StockAdjustment, SaleRecord, SalesReturnRecord, MobileVariant, SupplierPurchase, ImeiRecord, ActivityLog, RolePermissions, UsedPurchaseRecord } from '../types';
import {
  Search,
  Plus,
  Edit2,
  Trash2,
  Copy,
  Check,
  Download,
  Package,
  Layers,
  DollarSign,
  AlertTriangle,
  Tag,
  Lock,
  FileText,
  Archive,
  RotateCcw,
  History,
  X,
  Clock,
  UserCheck,
  Camera,
  LayoutGrid,
  List,
  Share2,
  Truck,
  Building2,
  Cpu,
  HardDrive,
  ArrowLeft,
  Eye,
  EyeOff,
  Phone,
  Users,
  Smartphone,
  ZoomIn,
} from 'lucide-react';
import { useToast } from './Toast';
import { ConfirmModal } from './ConfirmModal';
import { CategoryModal } from './CategoryModal';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { smartFilterAndSort } from '../utils/smartSearch';
import {
  isUsedCategory,
  normalizeCategoryKey,
  extractItemImeis,
  getActiveSoldImeiMap,
  lookupCodeInSoftwareRecords,
  playErrorAlertFeedback,
} from '../utils/imeiManager';
import { formatPhoneNumberForWhatsApp, openWhatsAppUrl } from '../utils/whatsappInvoice';

interface InventoryTabProps {
  inventory: InventoryItem[];
  currency: string;
  categories: string[];
  stockAdjustments?: StockAdjustment[];
  activities?: ActivityLog[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
  supplierPurchases?: SupplierPurchase[];
  imeiRecords?: ImeiRecord[];
  isAdmin?: boolean;
  permissions?: RolePermissions;
  onOpenAddModal: () => void;
  onOpenEditModal: (item: InventoryItem) => void;
  onDeleteItem: (id: string) => void;
  onPermanentDeleteItem?: (id: string) => void;
  onRestoreItem?: (id: string) => void;
  onAddCategory: (category: string) => void;
  onDeleteCategory: (category: string) => boolean;
  onRenameCategory?: (oldName: string, newName: string) => boolean;
  onOpenPdfReport?: (category?: string) => void;
  onOpenUsedMobiles?: () => void;
  onOpenAddUsedStock?: () => void;
  onBackToHome?: () => void;
}

const InventoryTabComponent: React.FC<InventoryTabProps> = ({
  inventory,
  currency,
  categories,
  stockAdjustments = [],
  activities = [],
  sales = [],
  salesReturns = [],
  supplierPurchases = [],
  imeiRecords = [],
  isAdmin = true,
  permissions,
  onOpenAddModal,
  onOpenEditModal,
  onDeleteItem,
  onPermanentDeleteItem,
  onRestoreItem,
  onAddCategory,
  onDeleteCategory,
  onRenameCategory,
  onOpenPdfReport,
  onOpenUsedMobiles,
  onOpenAddUsedStock,
  onBackToHome,
}) => {
  const { showToast } = useToast();
  const canViewCost = permissions?.canViewCostAndProfit ?? isAdmin;
  const canEdit = permissions?.canEditInventory ?? true;
  const canDelete = permissions?.canDeleteInventory ?? isAdmin;
  const canViewSupplierMoney = permissions?.canViewSupplierFinancials ?? isAdmin;
  const canAddNewProduct = permissions?.canAddNewProduct ?? canEdit;
  const canAddUsedMobile = permissions?.canAddUsedMobile ?? canEdit;
  const canViewUsedMobiles = permissions?.canViewUsedMobiles ?? true;
  const canViewUsedCustomers = permissions?.canViewUsedCustomers ?? true;
  const canManageCategories = permissions?.canManageCategories ?? canEdit;
  const canExportInventory = permissions?.canExportInventory ?? true;
  const canPrintOrShareInvoice = permissions?.canPrintOrShareInvoice ?? true;
  const [search, setSearch] = useState('');
  const [zoomUsedSeller, setZoomUsedSeller] = useState<{
    image: string;
    name: string;
    phone?: string;
    cnic?: string;
  } | null>(null);
  const scanDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (scanDebounceRef.current) clearTimeout(scanDebounceRef.current);
  }, []);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [inventoryTab, setInventoryTab] = useState<'all' | 'low' | 'archived'>('all');
  const [hideValuation, setHideValuation] = useState(false);
  const [copiedImei, setCopiedImei] = useState<string | null>(null);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [isAdjustmentsModalOpen, setIsAdjustmentsModalOpen] = useState(false);
  const [logModalTab, setLogModalTab] = useState<'activity' | 'adjustments'>('activity');
  const [productToDelete, setProductToDelete] = useState<InventoryItem | null>(null);
  const [productToPermanentDelete, setProductToPermanentDelete] = useState<InventoryItem | null>(null);
  const [isCameraScannerOpen, setIsCameraScannerOpen] = useState(false);

  const inventoryActivities = useMemo(() => {
    return (activities || []).filter(a => a.category === 'Inventory');
  }, [activities]);

  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [selectedProductPopup, setSelectedProductPopup] = useState<InventoryItem | null>(null);

  useEffect(() => {
    const hasOpenModal = Boolean(
      zoomUsedSeller || productToPermanentDelete || productToDelete || isAdjustmentsModalOpen || selectedProductPopup
    );
    if (!hasOpenModal) return;
    const handleHardwareBack = (e: Event) => {
      if (isCameraScannerOpen || isCategoryModalOpen) return;
      if (zoomUsedSeller) {
        e.preventDefault();
        setZoomUsedSeller(null);
      } else if (productToPermanentDelete) {
        e.preventDefault();
        setProductToPermanentDelete(null);
      } else if (productToDelete) {
        e.preventDefault();
        setProductToDelete(null);
      } else if (isAdjustmentsModalOpen) {
        e.preventDefault();
        setIsAdjustmentsModalOpen(false);
      } else if (selectedProductPopup) {
        e.preventDefault();
        setSelectedProductPopup(null);
      }
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [
    isCameraScannerOpen,
    isCategoryModalOpen,
    zoomUsedSeller,
    productToPermanentDelete,
    productToDelete,
    isAdjustmentsModalOpen,
    selectedProductPopup,
  ]);

  const selectedProductSupplierInfo = useMemo(() => {
    if (!selectedProductPopup) {
      return {
        entries: [] as Array<{
          key: string;
          billNo: string;
          partyName: string;
          partyPhone?: string;
          date: string;
          qty: number;
          costPrice: number;
          specsLabel: string;
          imeis: string[];
        }>,
        bySupplier: [] as Array<{
          partyName: string;
          partyPhone?: string;
          totalQty: number;
          billCount: number;
          lastDate: string;
        }>,
        imeiSourceMap: new Map<string, { partyName: string; billNo?: string }>(),
      };
    }

    const baseProductName = selectedProductPopup.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    const selectedCategory = (selectedProductPopup.category || '').trim().toLowerCase();
    const productBarcode = (selectedProductPopup.barcode || '').trim().toLowerCase();

    const productCategoryById = new Map<string, string>();
    const selectedProductIds = new Set<string>([selectedProductPopup.id]);
    for (const inv of inventory) {
      const invCat = (inv.category || '').trim().toLowerCase();
      productCategoryById.set(inv.id, invCat);
      const invBase = inv.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      if (invBase === baseProductName && invCat === selectedCategory) {
        selectedProductIds.add(inv.id);
      }
    }

    const productImeiSet = new Set<string>();
    const collectImeis = (raw?: string | string[]) => {
      if (!raw) return;
      if (Array.isArray(raw)) {
        raw.forEach(s => {
          const clean = (s || '').trim().toLowerCase();
          if (clean) productImeiSet.add(clean);
        });
      } else {
        raw.split(',').forEach(s => {
          const clean = s.trim().toLowerCase();
          if (clean) productImeiSet.add(clean);
        });
      }
    };
    collectImeis(selectedProductPopup.imei);
    collectImeis(selectedProductPopup.imeis);
    (selectedProductPopup.variants || []).forEach(v => collectImeis(v.imeis));

    const imeiSourceMap = new Map<string, { partyName: string; billNo?: string }>();
    const entries: Array<{
      key: string;
      billNo: string;
      partyName: string;
      partyPhone?: string;
      date: string;
      qty: number;
      costPrice: number;
      specsLabel: string;
      imeis: string[];
    }> = [];
    const seenBillKeys = new Set<string>();

    for (const pur of supplierPurchases) {
      if (!pur || pur.status === 'REVERSED') continue;
      for (let idx = 0; idx < (pur.items || []).length; idx++) {
        const pi = pur.items[idx];
        const piBase = (pi.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
        const piCat = (pi.category || '').trim().toLowerCase();
        const piBarcode = (pi.barcode || '').trim().toLowerCase();
        const piImeis = Array.from(
          new Set([
            ...(pi.imeis || []),
            ...(pi.imei ? pi.imei.split(',') : []),
          ].map(s => s.trim()).filter(Boolean))
        );

        const hasCategoryMismatch = Boolean(selectedCategory && piCat && piCat !== selectedCategory);
        const matchesBarcode =
          !hasCategoryMismatch &&
          Boolean(productBarcode && piBarcode && piBarcode === productBarcode);
        const matchesName =
          Boolean(baseProductName && piBase && piBase === baseProductName) &&
          (selectedCategory ? piCat === selectedCategory : true);
        const matchesImei =
          !hasCategoryMismatch &&
          piImeis.some(im => productImeiSet.has(im.toLowerCase()));

        if (matchesBarcode || matchesName || matchesImei) {
          piImeis.forEach(im => {
            imeiSourceMap.set(im.toLowerCase(), {
              partyName: pur.partyName,
              billNo: pur.billNo,
            });
          });

          const specsParts = [pi.color, pi.ram, pi.storage].filter(Boolean);
          const entryKey = `${pur.id || pur.billNo}::${idx}`;
          seenBillKeys.add(`${pur.partyName.toLowerCase()}::${pur.billNo.toLowerCase()}`);
          entries.push({
            key: entryKey,
            billNo: pur.billNo,
            partyName: pur.partyName,
            partyPhone: pur.partyPhone,
            date: pur.date,
            qty: Number(pi.qty) || 0,
            costPrice: Number(pi.costPrice) || 0,
            specsLabel: specsParts.join(' · '),
            imeis: piImeis,
          });
        }
      }
    }

    // Supplement with ImeiRecord supplier attribution (strictly scoped to the selected product & category)
    const fallbackGroups = new Map<string, { partyName: string; billNo: string; date: string; imeis: string[] }>();
    for (const rec of imeiRecords) {
      if (!rec) continue;
      const recBase = (rec.productName || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      const recCat = (rec.category || productCategoryById.get(rec.productId) || '').trim().toLowerCase();
      const recImeiClean = (rec.imei || '').trim().toLowerCase();
      const hasRecCategoryMismatch = Boolean(selectedCategory && recCat && recCat !== selectedCategory);
      const belongs =
        !hasRecCategoryMismatch &&
        (selectedProductIds.has(rec.productId) ||
          (recImeiClean !== '' && productImeiSet.has(recImeiClean)) ||
          (Boolean(baseProductName && recBase === baseProductName) &&
            (selectedCategory ? recCat === selectedCategory : true)));

      if (belongs && rec.purchaseParty) {
        if (recImeiClean && !imeiSourceMap.has(recImeiClean)) {
          imeiSourceMap.set(recImeiClean, {
            partyName: rec.purchaseParty,
            billNo: rec.purchaseBillNo,
          });
        }
        const billKey = `${rec.purchaseParty.toLowerCase()}::${(rec.purchaseBillNo || 'N/A').toLowerCase()}`;
        if (!seenBillKeys.has(billKey)) {
          const existing = fallbackGroups.get(billKey) || {
            partyName: rec.purchaseParty,
            billNo: rec.purchaseBillNo || 'Direct IMEI Log',
            date: rec.createdAt,
            imeis: [],
          };
          if (rec.imei) existing.imeis.push(rec.imei);
          fallbackGroups.set(billKey, existing);
        }
      }
    }

    fallbackGroups.forEach((grp, key) => {
      entries.push({
        key: `imei-grp-${key}`,
        billNo: grp.billNo,
        partyName: grp.partyName,
        date: grp.date,
        qty: grp.imeis.length || 1,
        costPrice: 0,
        specsLabel: '',
        imeis: grp.imeis,
      });
    });

    entries.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const supplierAgg = new Map<
      string,
      { partyName: string; partyPhone?: string; totalQty: number; billNos: Set<string>; lastDate: string }
    >();
    for (const ent of entries) {
      const k = ent.partyName.trim().toLowerCase();
      const cur = supplierAgg.get(k) || {
        partyName: ent.partyName,
        partyPhone: ent.partyPhone,
        totalQty: 0,
        billNos: new Set<string>(),
        lastDate: ent.date,
      };
      cur.totalQty += ent.qty;
      cur.billNos.add(ent.billNo);
      if (!cur.partyPhone && ent.partyPhone) cur.partyPhone = ent.partyPhone;
      if (new Date(ent.date).getTime() > new Date(cur.lastDate).getTime()) cur.lastDate = ent.date;
      supplierAgg.set(k, cur);
    }

    const bySupplier = Array.from(supplierAgg.values())
      .map(s => ({
        partyName: s.partyName,
        partyPhone: s.partyPhone,
        totalQty: s.totalQty,
        billCount: s.billNos.size,
        lastDate: s.lastDate,
      }))
      .sort((a, b) => b.totalQty - a.totalQty);

    return { entries, bySupplier, imeiSourceMap };
  }, [selectedProductPopup, supplierPurchases, imeiRecords, inventory]);

    const selectedUsedHistory = useMemo(() => {
    if (!selectedProductPopup) return [];
    const isUsedSelected =
      isUsedCategory(selectedProductPopup.category) ||
      Boolean(selectedProductPopup.purchasedFrom) ||
      Boolean(selectedProductPopup.purchasedPhone) ||
      Boolean(selectedProductPopup.purchasedCustomerImage) ||
      Boolean(selectedProductPopup.usedPurchaseHistory?.length);
    if (!isUsedSelected) return [];

    const normModel = (name?: string) =>
      (name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase().replace(/\s+/g, ' ');
    const targetBase = normModel(selectedProductPopup.name);
    const activeSoldMap = getActiveSoldImeiMap({ imeiRecords, sales, salesReturns });

    const matchingItems = inventory.filter(
      inv =>
        (inv.id === selectedProductPopup.id || isUsedCategory(inv.category)) &&
        normModel(inv.name) === targetBase
    );
    if (!matchingItems.some(inv => inv.id === selectedProductPopup.id)) {
      matchingItems.unshift(selectedProductPopup);
    }

    const records: Array<UsedPurchaseRecord & { isSold: boolean; soldInvoiceNo?: string }> = [];
    const seen = new Set<string>();

    const pushRec = (rec: UsedPurchaseRecord & { isSold: boolean; soldInvoiceNo?: string }, token: string) => {
      if (seen.has(token)) return;
      seen.add(token);
      records.push(rec);
    };

    for (const inv of matchingItems) {
      const invOut = (Number(inv.qty) || 0) <= 0 || inv.status === 'ARCHIVED';
      const historyList: UsedPurchaseRecord[] = Array.isArray(inv.usedPurchaseHistory)
        ? inv.usedPurchaseHistory
        : [];

      historyList.forEach((h, hIdx) => {
        const imeiClean = (h.imei || '').trim();
        const soldMeta = imeiClean ? activeSoldMap.get(imeiClean.toLowerCase()) : undefined;
        const matchedVar = h.variantId ? (inv.variants || []).find(v => v.id === h.variantId) : undefined;
        const varOut = matchedVar ? (Number(matchedVar.qty) || 0) <= 0 : invOut;
        const token = imeiClean
          ? `imei:${imeiClean.toLowerCase()}`
          : h.variantId
          ? `var:${inv.id}:${h.variantId}`
          : `hist:${inv.id}:${h.id || hIdx}`;
        pushRec(
          {
            ...h,
            id: h.id || `${inv.id}-h-${hIdx}`,
            purchasedFrom: h.purchasedFrom || inv.purchasedFrom || 'Walk-in Seller',
            purchasedPhone: h.purchasedPhone || inv.purchasedPhone || '',
            purchasedCnic: h.purchasedCnic || inv.purchasedCnic || '',
            purchasedCustomerImage: h.purchasedCustomerImage || inv.purchasedCustomerImage || '',
            ram: h.ram || inv.ram || '',
            storage: h.storage || inv.storage || '',
            color: h.color || inv.color || '',
            condition: h.condition || inv.condition || '',
            costPrice: Number(h.costPrice ?? inv.costPrice) || 0,
            salePrice: Number(h.salePrice ?? inv.salePrice) || 0,
            purchasedAt: h.purchasedAt || inv.createdAt || new Date().toISOString(),
            isSold: Boolean(soldMeta) || (matchedVar ? varOut : historyList.length === 1 && invOut),
            soldInvoiceNo: soldMeta?.invoiceNo,
          },
          token
        );
      });

      if (inv.variants && inv.variants.length > 0) {
        inv.variants.forEach((v, vIdx) => {
          const vImeis = (v.imeis || []).map(s => s.trim()).filter(Boolean);
          const primaryImei = vImeis[0] || '';
          const soldMeta = primaryImei ? activeSoldMap.get(primaryImei.toLowerCase()) : undefined;
          const vOut = (Number(v.qty) || 0) <= 0 || invOut;
          const token = primaryImei
            ? `imei:${primaryImei.toLowerCase()}`
            : `var:${inv.id}:${v.id || vIdx}`;
          pushRec(
            {
              id: `${inv.id}-v-${v.id || vIdx}`,
              itemId: inv.id,
              variantId: v.id,
              purchasedFrom: v.purchasedFrom || inv.purchasedFrom || 'Walk-in Seller',
              purchasedPhone: v.purchasedPhone || inv.purchasedPhone || '',
              purchasedCnic: v.purchasedCnic || inv.purchasedCnic || '',
              purchasedCustomerImage: v.purchasedCustomerImage || inv.purchasedCustomerImage || '',
              ram: v.ram || inv.ram || '',
              storage: v.storage || inv.storage || '',
              color: v.color || inv.color || '',
              condition: v.condition || inv.condition || '',
              imei: vImeis.join(', '),
              costPrice:
                v.costPrice !== '' && v.costPrice !== undefined
                  ? Number(v.costPrice) || 0
                  : Number(inv.costPrice) || 0,
              salePrice:
                v.salePrice !== '' && v.salePrice !== undefined
                  ? Number(v.salePrice) || 0
                  : Number(inv.salePrice) || 0,
              note: v.note || inv.note || '',
              purchasedAt: v.purchasedAt || inv.createdAt || new Date().toISOString(),
              isSold: Boolean(soldMeta) || vOut,
              soldInvoiceNo: soldMeta?.invoiceNo,
            },
            token
          );
        });
      } else {
        const imeisList = extractItemImeis(inv);
        const primaryImei = imeisList[0] || '';
        const soldMeta = primaryImei ? activeSoldMap.get(primaryImei.toLowerCase()) : undefined;
        const token = primaryImei ? `imei:${primaryImei.toLowerCase()}` : `item:${inv.id}`;
        pushRec(
          {
            id: `item-${inv.id}`,
            itemId: inv.id,
            purchasedFrom: inv.purchasedFrom || 'Walk-in Seller',
            purchasedPhone: inv.purchasedPhone || '',
            purchasedCnic: inv.purchasedCnic || '',
            purchasedCustomerImage: inv.purchasedCustomerImage || '',
            ram: inv.ram || '',
            storage: inv.storage || '',
            color: inv.color || '',
            condition: inv.condition || '',
            imei: imeisList.join(', '),
            costPrice: Number(inv.costPrice) || 0,
            salePrice: Number(inv.salePrice) || 0,
            note: inv.note || '',
            purchasedAt: inv.createdAt || new Date().toISOString(),
            isSold: Boolean(soldMeta) || invOut,
            soldInvoiceNo: soldMeta?.invoiceNo,
          },
          token
        );
      }
    }

    return records.sort(
      (a, b) => new Date(b.purchasedAt).getTime() - new Date(a.purchasedAt).getTime()
    );
  }, [selectedProductPopup, inventory, imeiRecords, sales, salesReturns]);

  const handleWhatsAppShareProduct = (item: InventoryItem) => {
    const shopName = 'FMZ Friends Mobile Zone';
    const lines: string[] = [];
    lines.push(`📦 *${shopName.toUpperCase()} - PRODUCT DETAILS*`);
    lines.push(`----------------------------------------`);
    lines.push(`• *Product:* ${item.name}`);
    lines.push(`• *Category:* ${item.category}`);
    lines.push(`• *Price:* ${currency} ${item.salePrice.toLocaleString()}`);
    lines.push(`• *In Stock:* ${item.qty} units`);
    if (item.barcode) {
      lines.push(`• *Barcode:* ${item.barcode}`);
    }

    if (item.variants && item.variants.length > 0) {
      lines.push(`\n*COLOR / SPECIFICATION VARIANTS:*`);
      item.variants.forEach((v: MobileVariant, idx: number) => {
        const spec = [v.ram, v.storage].filter(Boolean).join('/');
        const col = [spec, v.color].filter(Boolean).join(' • ') || `Variant ${idx + 1}`;
        const imeisStr = (v.imeis || []).filter(Boolean).join(', ');
        lines.push(`${idx + 1}. *${col}* - ${Number(v.qty ?? 0)} units${imeisStr ? `\n   IMEIs: ${imeisStr}` : ''}`);
      });
    } else if (item.imeis && item.imeis.filter(Boolean).length > 0) {
      lines.push(`\n*IMEIs:* ${item.imeis.filter(Boolean).join(', ')}`);
    } else if (item.imei) {
      lines.push(`\n*IMEI:* ${item.imei}`);
    }

    lines.push(`----------------------------------------`);
    lines.push(`Visit our shop or order now!`);

    const encoded = encodeURIComponent(lines.join('\n'));
    openWhatsAppUrl(`https://wa.me/?text=${encoded}`);
    showToast('Product details shared to WhatsApp!', 'success');
  };

  const handleDownloadProductPdf = (item: InventoryItem) => {
    const doc = new jsPDF();
    const shopName = 'FMZ Friends Mobile Zone';

    doc.setFontSize(18);
    doc.setTextColor(30, 58, 138);
    doc.text(shopName.toUpperCase(), 14, 20);

    doc.setFontSize(12);
    doc.setTextColor(100, 100, 100);
    doc.text('PRODUCT SPECIFICATION & IMEI RECORD', 14, 28);

    doc.setLineWidth(0.5);
    doc.setDrawColor(200, 200, 200);
    doc.line(14, 32, 196, 32);

    doc.setFontSize(11);
    doc.setTextColor(20, 20, 20);
    doc.text(`Product Name: ${item.name}`, 14, 42);
    doc.text(`Category: ${item.category}`, 14, 50);
    doc.text(`Sale Price: ${currency} ${item.salePrice.toLocaleString()}`, 14, 58);
    doc.text(`In-Stock Units: ${item.qty}`, 14, 66);
    doc.text(`Barcode / SKU: ${item.barcode || 'N/A'}`, 14, 74);
    doc.text(`Date Generated: ${new Date().toLocaleDateString()}`, 14, 82);

    const rows: any[] = [];
    if (item.variants && item.variants.length > 0) {
      item.variants.forEach((v: MobileVariant, idx: number) => {
        const imeisStr = (v.imeis || []).filter(Boolean).join(', ') || 'N/A';
        const spec = [v.ram, v.storage].filter(Boolean).join('/');
        const label = [spec, v.color].filter(Boolean).join(' • ') || 'Standard';
        rows.push([
          `Variant #${idx + 1}`,
          label,
          `${Number(v.qty ?? 0)} Units`,
          imeisStr
        ]);
      });
    } else {
      const rawImeis = [...(item.imeis || []), item.imei || ''].filter(Boolean);
      const uniqueImeis = Array.from(new Set(rawImeis.map(i => i.trim()).filter(Boolean)));
      rows.push(['Standard', 'Default', `${item.qty} Units`, uniqueImeis.join(', ') || 'N/A']);
    }

    autoTable(doc, {
      startY: 92,
      head: [['#', 'Color / Specification', 'Quantity', 'Dedicated IMEIs / Serial Numbers']],
      body: rows,
      theme: 'grid',
      headStyles: { fillColor: [37, 99, 235] },
      styles: { fontSize: 9, cellPadding: 4 },
    });

    doc.save(`product_${item.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_details.pdf`);
    showToast('Product PDF downloaded successfully!', 'success');
  };

  // Check if a product is referenced in historical sales
  const isProductReferenced = (itemId: string): boolean => {
    return sales.some(s => s.items.some(i => i.id === itemId));
  };

  // Consolidates products by base model title and category so all color variants live inside 1 product
  const unifiedInventory = useMemo(() => {
    const map = new Map<string, InventoryItem>();

    for (const item of inventory) {
      // Remove any trailing parentheses from older legacy items (e.g. "Model (Black)" -> "Model")
      const baseName = item.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
      const catKey = normalizeCategoryKey(item.category);
      const statusBucket = item.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE';
      // NEVER merge separate Used Mobile entries by model name — each piece has its own Cost, Sale, Condition & Seller
      // Also NEVER merge ARCHIVED items with ACTIVE items so old archived duplicates cannot hide newly inwarded stock
      const groupKey = isUsedCategory(item.category)
        ? `${statusBucket}:::${catKey}:::${item.id}`
        : `${statusBucket}:::${catKey}:::${(baseName || item.name).toLowerCase()}`;

      if (!map.has(groupKey)) {
        const initialVariants: MobileVariant[] = item.variants && item.variants.length > 0
          ? [...item.variants]
          : [{
              id: 'var-' + item.id,
              ram: item.ram || '',
              storage: item.storage || '',
              color: item.color || (item.name.match(/\(([^)]+)\)/)?.[1] || ''),
              costPrice: item.costPrice,
              wholesalePrice: item.wholesalePrice !== undefined ? item.wholesalePrice : '',
              salePrice: item.salePrice,
              qty: item.qty,
              note: item.note,
              condition: item.condition,
              imeis: item.imeis && item.imeis.length > 0 ? [...item.imeis] : item.imei ? [item.imei] : [],
            }];

        map.set(groupKey, {
          ...item,
          name: isUsedCategory(item.category) ? item.name : baseName || item.name,
          variants: initialVariants,
        });
      } else {
        // Merge with existing product group
        const existing = map.get(groupKey)!;
        const newQty = existing.qty + item.qty;
        const existingImeisList = existing.imeis || (existing.imei ? existing.imei.split(',').map(s => s.trim()).filter(Boolean) : []);
        const itemImeisList = item.imeis || (item.imei ? item.imei.split(',').map(s => s.trim()).filter(Boolean) : []);
        const combinedImeis = Array.from(new Set([...existingImeisList, ...itemImeisList]));

        const curVariants = [...(existing.variants || [])];
        if (item.variants && item.variants.length > 0) {
          curVariants.push(...item.variants);
        } else {
          curVariants.push({
            id: 'var-' + item.id,
            ram: item.ram || '',
            storage: item.storage || '',
            color: item.color || (item.name.match(/\(([^)]+)\)/)?.[1] || ''),
            costPrice: item.costPrice,
            wholesalePrice: item.wholesalePrice !== undefined ? item.wholesalePrice : '',
            salePrice: item.salePrice,
            qty: item.qty,
            note: item.note,
            imeis: itemImeisList,
          });
        }

        map.set(groupKey, {
          ...existing,
          qty: newQty,
          image: existing.image || item.image,
          imeis: combinedImeis,
          imei: combinedImeis.join(', '),
          variants: curVariants,
        });
      }
    }

    return Array.from(map.values());
  }, [inventory]);

  const filtered = useMemo(() => {
    const preFiltered = unifiedInventory.filter(item => {
      if (inventoryTab === 'archived') {
        if (item.status !== 'ARCHIVED') return false;
      } else {
        if (item.status === 'ARCHIVED') return false;
        if (inventoryTab === 'low' && item.qty > 1) return false;
      }
      if (categoryFilter !== 'ALL' && normalizeCategoryKey(item.category) !== normalizeCategoryKey(categoryFilter)) return false;
      return true;
    });

    const sortActiveStockFirst = (list: InventoryItem[]) =>
      [...list].sort((a, b) => {
        const aOut = (Number(a.qty) || 0) > 0 ? 0 : 1;
        const bOut = (Number(b.qty) || 0) > 0 ? 0 : 1;
        if (aOut !== bOut) return aOut - bOut;
        return 0;
      });

    if (!search.trim()) {
      return sortActiveStockFirst(preFiltered);
    }

    const searched = smartFilterAndSort(preFiltered, search, item => {
      const imeiString = [
        item.imei || '',
        ...(item.imeis || []),
        ...(item.variants?.flatMap(v => v.imeis || []) || []),
      ].join(' ');

      const variantSpecsAndColors = (item.variants || [])
        .map(v => `${v.ram || ''} ${v.storage || ''} ${v.color || ''} ${v.note || ''}`)
        .join(' ');

      return {
        primary: [item.name, item.category],
        secondary: [item.ram, item.storage, item.color, item.note, variantSpecsAndColors, item.barcode, imeiString],
      };
    });

    return sortActiveStockFirst(searched);
  }, [unifiedInventory, search, categoryFilter, inventoryTab]);

  const activeItems = useMemo(() => {
    return inventory.filter(i => i.status !== 'ARCHIVED');
  }, [inventory]);

  const archivedCount = useMemo(() => {
    return unifiedInventory.filter(i => i.status === 'ARCHIVED').length;
  }, [unifiedInventory]);

  const totalCostValuation = useMemo(() => {
    return activeItems.reduce((acc, i) => {
      if (i.variants && i.variants.length > 0) {
        const varQtySum = i.variants.reduce((s, v) => s + (Number(v.qty) || 0), 0);
        if (varQtySum > 0) {
          return (
            acc +
            i.variants.reduce((s, v) => {
              const vCost = v.costPrice !== '' && v.costPrice !== undefined && Number(v.costPrice) > 0 ? Number(v.costPrice) : i.costPrice;
              return s + vCost * (Number(v.qty) || 0);
            }, 0)
          );
        }
      }
      return acc + i.costPrice * i.qty;
    }, 0);
  }, [activeItems]);

  const totalRetailValuation = useMemo(() => {
    return activeItems.reduce((acc, i) => {
      if (i.variants && i.variants.length > 0) {
        const varQtySum = i.variants.reduce((s, v) => s + (Number(v.qty) || 0), 0);
        if (varQtySum > 0) {
          return (
            acc +
            i.variants.reduce((s, v) => {
              const vSale = v.salePrice !== '' && v.salePrice !== undefined && Number(v.salePrice) > 0 ? Number(v.salePrice) : i.salePrice;
              return s + vSale * (Number(v.qty) || 0);
            }, 0)
          );
        }
      }
      return acc + i.salePrice * i.qty;
    }, 0);
  }, [activeItems]);

  const totalUnits = useMemo(() => {
    return activeItems.reduce((acc, i) => acc + i.qty, 0);
  }, [activeItems]);

  // Low stock alert: only when an active product has 1 single unit remaining (or 0)
  const lowStockCount = useMemo(() => {
    return unifiedInventory.filter(i => i.status !== 'ARCHIVED' && i.qty <= 1).length;
  }, [unifiedInventory]);

  // Per-category Products & Total Pieces count (e.g., Android: 12 Products • 48 Pcs)
  const categoryStats = useMemo(() => {
    const statsMap = new Map<string, { products: number; pieces: number }>();
    categories.forEach(c => statsMap.set(c, { products: 0, pieces: 0 }));

    const sourceItems = unifiedInventory.filter(item => {
      if (inventoryTab === 'archived') return item.status === 'ARCHIVED';
      if (item.status === 'ARCHIVED') return false;
      if (inventoryTab === 'low') return item.qty <= 1;
      return true;
    });

    let totalProducts = 0;
    let totalPieces = 0;

    for (const item of sourceItems) {
      totalProducts += 1;
      const qty = Math.max(0, Number(item.qty) || 0);
      totalPieces += qty;

      const itemCatNorm = normalizeCategoryKey(item.category);
      const matchedCat =
        categories.find(c => normalizeCategoryKey(c) === itemCatNorm) ||
        item.category ||
        'Uncategorized';
      const cur = statsMap.get(matchedCat) || { products: 0, pieces: 0 };
      cur.products += 1;
      cur.pieces += qty;
      statsMap.set(matchedCat, cur);
    }

    return { totalProducts, totalPieces, statsMap };
  }, [unifiedInventory, categories, inventoryTab]);

  const handleCopyImei = (imei: string) => {
    navigator.clipboard.writeText(imei);
    setCopiedImei(imei);
    showToast(`IMEI ${imei} copied to clipboard`, 'info');
    setTimeout(() => setCopiedImei(null), 2000);
  };

  const handleExportCSV = () => {
    if (inventory.length === 0) {
      showToast('No inventory to export', 'warning');
      return;
    }

    const headers = canViewCost
      ? ['ID', 'Product Name', 'Category', 'Status', 'IMEI', 'Cost Price', 'Sale Price', 'Stock Qty']
      : ['ID', 'Product Name', 'Category', 'Status', 'IMEI', 'Sale Price', 'Stock Qty'];
    const rows = inventory.map(i =>
      canViewCost
        ? [
            i.id,
            `"${i.name}"`,
            `"${i.category}"`,
            i.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
            i.imei || '',
            i.costPrice,
            i.salePrice,
            i.qty,
          ]
        : [
            i.id,
            `"${i.name}"`,
            `"${i.category}"`,
            i.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
            i.imei || '',
            i.salePrice,
            i.qty,
          ]
    );

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inventory_stock_${new Date().toISOString().substring(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Inventory exported to CSV', 'success');
  };

  return (
    <div className="space-y-3 pb-24 animate-tab-enter">
      {/* Top Blue Header + Overlapping Summary Card (iOS Liquid Glass) */}
      <div>
        <div className="ios-liquid-banner-blue ios-liquid-sheen-layer text-white rounded-2xl pt-3.5 pb-11 px-3.5 sm:px-5">
          {/* Row 1: Title & Quick Action Pills */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {onBackToHome && (
                <button
                  type="button"
                  onClick={onBackToHome}
                  className="lg:hidden w-8 h-8 -ml-1 rounded-full hover:bg-white/15 flex items-center justify-center transition cursor-pointer shrink-0"
                  aria-label="Back to home"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
              )}
              <div className="min-w-0">
                <h2 className="text-lg sm:text-xl font-extrabold tracking-tight truncate">
                  Inventory &amp; Stock
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {canViewUsedMobiles && onOpenUsedMobiles && (
                <button
                  type="button"
                  onClick={onOpenUsedMobiles}
                  className="px-2.5 py-1.5 rounded-full bg-violet-500/85 hover:bg-violet-500 text-white text-[11px] font-extrabold shadow-xs transition cursor-pointer inline-flex items-center gap-1"
                  title="Open Used Mobiles & Seller Receipts"
                >
                  <Smartphone className="w-3 h-3" />
                  <span>Used</span>
                </button>
              )}

              {canManageCategories && (
                <button
                  type="button"
                  onClick={() => setIsCategoryModalOpen(true)}
                  className="px-2.5 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold transition cursor-pointer inline-flex items-center gap-1"
                  title="Manage Categories"
                >
                  <Tag className="w-3 h-3" />
                  <span className="hidden sm:inline">Categories</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setLogModalTab('activity');
                  setIsAdjustmentsModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-full bg-slate-900/90 hover:bg-slate-900 text-white text-[11px] font-black tracking-wide uppercase shadow-xs transition cursor-pointer inline-flex items-center gap-1.5"
                title="View Inventory Logs & Missing Alerts"
              >
                <History className="w-3 h-3" />
                <span>Logs</span>
                {(inventoryActivities.length > 0 || stockAdjustments.length > 0) && (
                  <span className="bg-amber-400 text-slate-950 text-[9px] px-1.5 py-0.2 rounded-full font-black tabular-nums">
                    {inventoryActivities.length + stockAdjustments.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Row 2: Clean Underline Sub-Tabs */}
          <div className="mt-3.5 flex items-center gap-6 border-b border-white/15 overflow-x-auto no-scrollbar">
            {([
              { id: 'all', label: `All Stock (${unifiedInventory.filter(i => i.status !== 'ARCHIVED').length})` },
              { id: 'low', label: `Low Stock (${lowStockCount})` },
              { id: 'archived', label: `Archived (${archivedCount})` },
            ] as const).map(tab => {
              const active = inventoryTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInventoryTab(tab.id)}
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

        {/* Overlapping Frosted Valuation & Stock Card */}
        <div className="-mt-8 mx-2 sm:mx-4 ios-liquid-surface rounded-2xl px-3.5 py-3 relative z-10">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            {canViewCost ? (
              <button
                type="button"
                onClick={() => setHideValuation(prev => !prev)}
                className="text-[11px] font-medium text-slate-500 hover:text-slate-700 flex items-center gap-1 cursor-pointer"
              >
                {hideValuation ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{hideValuation ? 'Show Valuation' : 'Hide Valuation'}</span>
              </button>
            ) : (
              <span className="text-[11px] font-medium text-slate-500">
                Catalog Overview
              </span>
            )}

            {canExportInventory && (
              <div className="flex items-center gap-1.5">
                {onOpenPdfReport && (
                  <button
                    type="button"
                    onClick={() => onOpenPdfReport(categoryFilter !== 'ALL' ? categoryFilter : 'all')}
                    className="px-2 py-0.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/70 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer transition"
                    title="Export Stock PDF Report"
                  >
                    <FileText className="w-3 h-3" />
                    <span>PDF</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCSV}
                  className="px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200/80 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer transition"
                  title="Export CSV"
                >
                  <Download className="w-3 h-3" />
                  <span>CSV</span>
                </button>
              </div>
            )}
          </div>

          {canViewCost ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex-1 text-center py-0.5">
                  <p className="text-base sm:text-xl font-extrabold text-slate-900 tabular-nums leading-tight">
                    {hideValuation
                      ? `${currency} •••••`
                      : `${currency} ${totalCostValuation.toLocaleString()}`}
                  </p>
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">Cost Value</p>
                </div>

                <div className="w-px h-9 bg-slate-100 shrink-0" />

                <div className="flex-1 text-center py-0.5">
                  <p className="text-base sm:text-xl font-extrabold text-emerald-600 tabular-nums leading-tight">
                    {hideValuation
                      ? `${currency} •••••`
                      : `${currency} ${totalRetailValuation.toLocaleString()}`}
                  </p>
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">Retail Value</p>
                </div>
              </div>

              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                <span>
                  Stock:{' '}
                  <strong className="text-slate-800">{totalUnits.toLocaleString()} pcs</strong> ·{' '}
                  {activeItems.length} entries
                </span>
                <span>
                  Est. Margin:{' '}
                  <strong className="text-emerald-600">
                    {hideValuation
                      ? `${currency} ••••`
                      : `+${currency} ${(totalRetailValuation - totalCostValuation).toLocaleString()}`}
                  </strong>
                </span>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 text-center py-0.5">
              <div className="flex-1">
                <p className="text-base sm:text-xl font-extrabold text-blue-600 tabular-nums">
                  {totalUnits.toLocaleString()} pcs
                </p>
                <p className="text-[11px] font-medium text-slate-500">Total In Stock</p>
              </div>
              <div className="w-px h-9 bg-slate-100 shrink-0" />
              <div className="flex-1">
                <p className="text-base sm:text-xl font-extrabold text-rose-600 tabular-nums">
                  {lowStockCount} items
                </p>
                <p className="text-[11px] font-medium text-slate-500">Low Stock (≤ 1)</p>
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
            placeholder="Search Model, Brand, IMEI, Barcode..."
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

        {/* Clean View Switcher */}
        <div className="h-10 ios-liquid-chip p-1 rounded-xl inline-flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`h-8 px-2.5 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              viewMode === 'grid' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
            }`}
            title="Product Cards"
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
            title="Table View"
          >
            <List className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Table</span>
          </button>
        </div>
      </div>

      {/* Category Filter Strip */}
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
          <span className="text-[11px] font-extrabold">All</span>
          <span
            className={`text-[10px] font-bold tabular-nums ${
              categoryFilter === 'ALL' ? 'text-blue-100' : 'text-slate-400'
            }`}
          >
            {categoryStats.totalProducts}·{categoryStats.totalPieces}
          </span>
        </button>
        {categories.map(cat => {
          const st = categoryStats.statsMap.get(cat) || { products: 0, pieces: 0 };
          const isActive = categoryFilter === cat;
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
              <span
                className={`text-[10px] font-bold tabular-nums ${
                  isActive ? 'text-blue-100' : 'text-slate-400'
                }`}
              >
                {st.products}·{st.pieces}
              </span>
            </button>
          );
        })}
      </div>

      {/* Model / Pieces Count Strip */}
      <div className="flex items-center justify-between px-1 text-[11px] text-slate-500 font-semibold">
        <span>
          {inventoryTab === 'low'
            ? 'Low Stock Products (≤ 1 unit)'
            : inventoryTab === 'archived'
            ? 'Archived Catalog'
            : categoryFilter === 'ALL'
            ? 'All Products'
            : categoryFilter}
        </span>
        <span className="tabular-nums font-bold text-slate-700">
          {filtered.length} models ·{' '}
          {filtered.reduce((sum, item) => sum + Math.max(0, Number(item.qty) || 0), 0).toLocaleString()} pcs
        </span>
      </div>

      {/* Used Android Customer & Receipts Strip when filtering Used category */}
      {categoryFilter !== 'ALL' && isUsedCategory(categoryFilter) && canViewUsedMobiles && onOpenUsedMobiles && (
        <div className="ios-liquid-surface rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 border border-purple-200/80">
          <div className="min-w-0">
            <span className="text-xs font-extrabold text-slate-900 block">
              Used Android Customers &amp; Purchase Receipts
            </span>
            <span className="text-[11px] text-slate-500 font-medium">
              View all seller photos, phone numbers, and purchase receipts in one place
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {canAddUsedMobile && onOpenAddUsedStock && (
              <button
                type="button"
                onClick={onOpenAddUsedStock}
                className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" /> Add Used Mobile
              </button>
            )}
            <button
              type="button"
              onClick={onOpenUsedMobiles}
              className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition whitespace-nowrap"
            >
              <Users className="w-3.5 h-3.5" /> {canViewUsedCustomers ? 'Customers & Receipts' : 'Used Stock'}
            </button>
          </div>
        </div>
      )}

      {/* Product Grid / Table */}
      <div className="space-y-3">
        {viewMode === 'grid' ? (
          /* Smart App 3-Column Card Grid on Mobile (Bigger & Taller Cards) -> 4/5/6 on Larger Screens */
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-3.5">
            {filtered.length === 0 ? (
              <div className="col-span-full text-center py-14 ios-liquid-surface rounded-2xl">
                <Package className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                <p className="font-bold text-slate-700 text-sm">No matching products found</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Try another search query, category, or tap ADD PRODUCT below.
                </p>
              </div>
            ) : (
              filtered.map(item => {
                const isArchived = item.status === 'ARCHIVED';
                const specs = Array.from(
                  new Set(
                    [
                      ...(item.variants || []).map(v => [v.ram, v.storage].filter(Boolean).join('/')),
                      [item.ram, item.storage].filter(Boolean).join('/'),
                    ].filter(Boolean)
                  )
                );
                const isUsed = isUsedCategory(item.category);
                const condLabel = item.condition || (item.variants || []).find(v => v.condition)?.condition;
                const cardImeis = isUsed ? extractItemImeis(item) : [];
                const prices = (item.variants || []).map(v => Number(v.salePrice)).filter(p => !isNaN(p) && p > 0);
                if (prices.length === 0) prices.push(item.salePrice);
                const minPrice = Math.min(...prices);
                const maxPrice = Math.max(...prices);
                const priceLabel =
                  minPrice === maxPrice
                    ? `${currency} ${minPrice.toLocaleString()}`
                    : `${currency} ${minPrice.toLocaleString()}+`;

                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedProductPopup(item)}
                    className={`ios-liquid-tile rounded-2xl p-2 sm:p-3 hover:!border-blue-400 cursor-pointer flex flex-col justify-between group min-w-0 ${
                      isArchived ? 'opacity-75' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      {/* Larger Smart Product Image Stage */}
                      <div className="relative w-full h-24 sm:h-32 md:h-36 rounded-xl overflow-hidden bg-slate-50 border border-slate-100 flex items-center justify-center p-1.5 sm:p-2">
                        {item.image ? (
                          <img
                            src={item.image}
                            alt={item.name}
                            className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-200"
                          />
                        ) : (
                          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center font-black text-lg sm:text-xl shadow-inner">
                            {item.name.charAt(0).toUpperCase()}
                          </div>
                        )}
                        {isArchived ? (
                          <span className="absolute top-1.5 right-1.5 bg-slate-800/90 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-md">
                            Arch
                          </span>
                        ) : item.qty <= 0 ? (
                          <span className="absolute top-1.5 right-1.5 bg-rose-50 text-rose-600 border border-rose-200 text-[9px] font-bold px-1.5 py-0.5 rounded-md">
                            Out
                          </span>
                        ) : item.qty === 1 ? (
                          <span className="absolute top-1.5 right-1.5 bg-amber-50 text-amber-700 border border-amber-200 text-[9px] font-bold px-1.5 py-0.5 rounded-md">
                            Low
                          </span>
                        ) : null}
                      </div>

                      {/* Product Title */}
                      <h4 className="font-extrabold text-slate-900 text-[11.5px] sm:text-[13px] line-clamp-2 mt-2 leading-snug min-h-[2rem] group-hover:text-blue-600 transition">
                        {item.name}
                      </h4>

                      {/* Subtle Spec / Category Subtitle */}
                      <p className="text-[10px] sm:text-[11px] text-slate-500 font-medium truncate mt-0.5 leading-tight">
                        {specs.length > 0 ? specs[0] : item.category}
                        {condLabel ? ` · ${condLabel}` : ''}
                        {cardImeis.length === 1 ? ` · #${cardImeis[0].slice(-5)}` : ''}
                        {item.variants && item.variants.length > 1 ? ` · ${item.variants.length}v` : ''}
                      </p>
                    </div>

                    {/* Clean Price & Stock Footer */}
                    <div className="mt-2 pt-1.5 border-t border-slate-100 flex items-center justify-between gap-1 min-w-0">
                      <span className="tabular-nums font-extrabold text-blue-600 text-[11px] sm:text-[13px] truncate">
                        {priceLabel}
                      </span>
                      <span
                        className={`tabular-nums font-bold text-[10px] sm:text-[11px] shrink-0 ${
                          item.qty > 1
                            ? 'text-emerald-600'
                            : item.qty === 1
                            ? 'text-amber-600'
                            : 'text-rose-600'
                        }`}
                      >
                        {item.qty === 1 ? '1 left' : `${item.qty} pcs`}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
            /* Table View */
            <div className="ios-liquid-surface rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="p-3">Product Name</th>
                      <th className="p-3">Category</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">IMEI / Barcode</th>
                      {canViewCost && <th className="p-3 text-right">Cost Price</th>}
                      <th className="p-3 text-right">Sale Price</th>
                      <th className="p-3 text-center">In Stock</th>
                      <th className="p-3 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filtered.length === 0 ? (
                      <tr>
                        <td colSpan={canViewCost ? 8 : 7} className="text-center py-12 text-slate-400">
                          <Package className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                          <p className="font-semibold text-slate-700">No matching products found</p>
                          <p className="text-[11px] text-slate-400">Try adjusting your search query or category filter</p>
                        </td>
                      </tr>
                    ) : (
                      filtered.map(item => {
                        const isArchived = item.status === 'ARCHIVED';

                        return (
                          <tr key={item.id} className={`transition ${isArchived ? 'bg-slate-50/70 opacity-75' : 'hover:bg-slate-50/60'}`}>
                            <td
                              onClick={() => setSelectedProductPopup(item)}
                              className="p-3 font-semibold text-slate-900 cursor-pointer group"
                              title="Click to view Product Details & Supplier Source"
                            >
                              <div className="flex items-center gap-2.5">
                                {item.image ? (
                                  <div className="w-9 h-9 rounded-lg border border-slate-200 overflow-hidden bg-slate-50 shrink-0 shadow-2xs">
                                    <img
                                      src={item.image}
                                      alt={item.name}
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                ) : (
                                  <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 font-bold shrink-0 text-xs">
                                    {item.name.charAt(0).toUpperCase()}
                                  </div>
                                )}
                                <div>
                                  <p className="font-bold text-slate-900 group-hover:text-blue-600 transition leading-snug">{item.name}</p>
                                  {(() => {
                                    const specs = Array.from(
                                      new Set(
                                        [
                                          ...(item.variants || []).map(v => [v.ram, v.storage].filter(Boolean).join('/')),
                                          [item.ram, item.storage].filter(Boolean).join('/'),
                                        ].filter(Boolean)
                                      )
                                    );
                                    if (specs.length === 0) return null;
                                    return (
                                      <div className="flex flex-wrap gap-1 mt-0.5">
                                        {specs.map((sp, sIdx) => (
                                          <span
                                            key={sIdx}
                                            className="inline-flex items-center gap-0.5 text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200/70 px-1.5 py-0.2 rounded"
                                          >
                                            {sp}
                                          </span>
                                        ))}
                                      </div>
                                    );
                                  })()}
                                </div>
                              </div>
                            </td>
                            <td className="p-3">
                              <span className="inline-block px-2 py-0.5 rounded-md font-medium text-[11px] bg-slate-100 text-slate-700">
                                {item.category}
                              </span>
                            </td>
                            <td className="p-3">
                              {isArchived ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                                  <Archive className="w-3 h-3 text-slate-500" /> Archived
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                                  Active
                                </span>
                              )}
                            </td>
                            <td className="p-3">
                              {item.imeis && item.imeis.length > 0 ? (
                                <div className="space-y-0.5">
                                  {item.imeis.slice(0, 2).map((im, idx) => (
                                    <div
                                      key={idx}
                                      className="flex items-center gap-1.5 tabular-nums text-[11px] text-blue-700"
                                    >
                                      <span>{im}</span>
                                      <button
                                        type="button"
                                        onClick={() => handleCopyImei(im)}
                                        className="text-slate-400 hover:text-blue-600 p-0.5 rounded cursor-pointer"
                                        title="Copy IMEI"
                                      >
                                        {copiedImei === im ? (
                                          <Check className="w-3 h-3 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                      </button>
                                    </div>
                                  ))}
                                  {item.imeis.length > 2 && (
                                    <p className="text-[9px] text-blue-600 font-semibold">
                                      +{item.imeis.length - 2} more IMEIs
                                    </p>
                                  )}
                                </div>
                              ) : item.imei ? (
                                <div className="flex items-center gap-1.5 tabular-nums text-[11px] text-blue-700">
                                  <span>{item.imei}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyImei(item.imei!)}
                                    className="text-slate-400 hover:text-blue-600 p-0.5 rounded cursor-pointer"
                                    title="Copy IMEI"
                                  >
                                    {copiedImei === item.imei ? (
                                      <Check className="w-3 h-3 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>
                              ) : item.barcode ? (
                                <span className="tabular-nums text-[11px] text-slate-500">{item.barcode}</span>
                              ) : (
                                <span className="text-slate-400 text-[11px]">--</span>
                              )}
                            </td>
                            {canViewCost && (
                              <td className="p-3 text-right tabular-nums text-slate-600 font-medium">
                                {(() => {
                                  const costs = (item.variants || [])
                                    .map(v => Number(v.costPrice))
                                    .filter(p => !isNaN(p) && p > 0);
                                  if (costs.length === 0) costs.push(item.costPrice);
                                  const minCost = Math.min(...costs);
                                  const maxCost = Math.max(...costs);
                                  return minCost === maxCost
                                    ? `${currency} ${minCost.toLocaleString()}`
                                    : `${currency} ${minCost.toLocaleString()} - ${maxCost.toLocaleString()}`;
                                })()}
                              </td>
                            )}
                            <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                              {(() => {
                                const prices = (item.variants || []).map(v => Number(v.salePrice)).filter(p => !isNaN(p) && p > 0);
                                if (prices.length === 0) prices.push(item.salePrice);
                                const minPrice = Math.min(...prices);
                                const maxPrice = Math.max(...prices);
                                return minPrice === maxPrice
                                  ? `${currency} ${minPrice.toLocaleString()}`
                                  : `${currency} ${minPrice.toLocaleString()} - ${maxPrice.toLocaleString()}`;
                              })()}
                            </td>
                            <td className="p-3 text-center">
                              <span
                                className={`tabular-nums font-bold text-xs px-2.5 py-0.5 rounded-full ${
                                  item.qty > 1
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : item.qty === 1
                                    ? 'bg-amber-100 text-amber-800 font-extrabold border border-amber-300'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {item.qty === 1 ? '1 (Single Left)' : item.qty}
                              </span>
                            </td>
                            <td className="p-3 text-center">
                              {isArchived ? (
                                canDelete ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => onRestoreItem && onRestoreItem(item.id)}
                                      className="px-2 py-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition flex items-center gap-1 cursor-pointer"
                                      title="Restore / Unarchive Product"
                                    >
                                      <RotateCcw className="w-3 h-3" /> Restore
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setProductToPermanentDelete(item)}
                                      className="px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition flex items-center gap-1 cursor-pointer"
                                      title="Permanently delete from database"
                                    >
                                      <Trash2 className="w-3 h-3 text-rose-600" /> Permanent Delete
                                    </button>
                                  </div>
                                ) : (
                                  <span
                                    className="inline-flex items-center gap-1 text-[10px] text-slate-400 font-semibold bg-slate-100 px-2 py-0.5 rounded-md cursor-not-allowed"
                                    title="Archived items locked for your role"
                                  >
                                    <Lock className="w-3 h-3 text-slate-400" />
                                    Locked
                                  </span>
                                )
                              ) : canEdit || canDelete ? (
                                <div className="inline-flex items-center gap-1">
                                  {canEdit && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenEditModal(item)}
                                      className="p-1 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                                      title="Edit Product"
                                    >
                                      <Edit2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => setProductToDelete(item)}
                                      className="p-1 text-slate-500 hover:text-rose-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                                      title="Delete / Archive Product"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-400 font-semibold">View Only</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

      {/* Full-Screen Product Details View (WhatsApp Share & Product PDF excluding wholesale/cost) */}
      {selectedProductPopup && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[60] h-[100dvh] flex flex-col bg-slate-50 text-slate-800 overflow-hidden animate-tab-enter">
          {/* Top Liquid Blue Header with Safe Area support */}
          <div className="app-fullscreen-modal-header bg-gradient-to-r from-blue-700 via-blue-600 to-indigo-700 text-white px-3 sm:px-6 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-4 shrink-0 shadow-md">
            <div className="flex items-center justify-between gap-3 max-w-5xl mx-auto">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setSelectedProductPopup(null)}
                  className="w-9 h-9 -ml-1 rounded-full hover:bg-white/20 active:scale-95 flex items-center justify-center transition cursor-pointer shrink-0"
                  aria-label="Back to Inventory"
                >
                  <ArrowLeft className="w-5 h-5 text-white" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] font-black uppercase tracking-wider bg-white/20 text-white px-2 py-0.5 rounded-full">
                      {selectedProductPopup.category}
                    </span>
                    <span className="text-xs font-semibold text-blue-100">
                      Product Specifications
                    </span>
                  </div>
                  <h2 className="text-base sm:text-lg font-black tracking-tight truncate text-white mt-0.5">
                    {selectedProductPopup.name}
                  </h2>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-black px-2.5 py-1 rounded-full inline-flex items-center gap-1 shadow-xs bg-emerald-500 text-white">
                  <Package className="w-3.5 h-3.5" />
                  {selectedProductPopup.qty} In Stock
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedProductPopup(null)}
                  className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition cursor-pointer"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          {/* Scrollable Content Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4 space-y-4 max-w-5xl mx-auto w-full pb-28">
            {/* Product Card / Image & Info */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3 sm:gap-4 bg-white p-3.5 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs">
              {selectedProductPopup.image ? (
                <div className="w-20 h-20 sm:w-28 sm:h-28 rounded-xl border border-slate-200 overflow-hidden bg-white shadow-xs shrink-0 flex items-center justify-center p-1">
                  <img
                    src={selectedProductPopup.image}
                    alt={selectedProductPopup.name}
                    className="w-full h-full object-contain rounded-lg"
                  />
                </div>
              ) : (
                <div className="w-20 h-20 sm:w-28 sm:h-28 rounded-xl bg-blue-600 text-white flex items-center justify-center font-black text-2xl sm:text-3xl shadow-md shrink-0">
                  {selectedProductPopup.name.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="space-y-2 text-left w-full">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 bg-blue-100 text-blue-800 rounded-md">
                    {selectedProductPopup.category}
                  </span>
                  <h4 className="font-extrabold text-slate-900 text-base sm:text-lg mt-1">{selectedProductPopup.name}</h4>
                  {(() => {
                    const popupSpecs = Array.from(
                      new Set(
                        [
                          ...(selectedProductPopup.variants || []).map(v =>
                            [v.ram, v.storage].filter(Boolean).join(' / ')
                          ),
                          [selectedProductPopup.ram, selectedProductPopup.storage].filter(Boolean).join(' / '),
                        ].filter(Boolean)
                      )
                    );
                    if (popupSpecs.length === 0) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        {popupSpecs.map((spec, sIdx) => (
                          <span
                            key={sIdx}
                            className="inline-flex items-center gap-1 text-[11px] font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-lg"
                          >
                            <Cpu className="w-3 h-3 text-indigo-600" />
                            <span>{spec}</span>
                          </span>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                  <div>
                    <span className="text-slate-400 block text-[10px] font-bold uppercase">Sale Price</span>
                    <span className="tabular-nums font-black text-blue-600 text-sm sm:text-base">
                      {(() => {
                        const prices = (selectedProductPopup.variants || [])
                          .map(v => Number(v.salePrice))
                          .filter(p => !isNaN(p) && p > 0);
                        if (prices.length === 0) prices.push(selectedProductPopup.salePrice);
                        const minP = Math.min(...prices);
                        const maxP = Math.max(...prices);
                        return minP === maxP
                          ? `${currency} ${minP.toLocaleString()}`
                          : `${currency} ${minP.toLocaleString()} - ${maxP.toLocaleString()}`;
                      })()}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[10px] font-bold uppercase">In Stock</span>
                    <span className="tabular-nums font-bold text-slate-800 text-sm sm:text-base">
                      {selectedProductPopup.qty} units
                    </span>
                  </div>
                </div>
                {selectedProductPopup.barcode && (
                  <div className="text-xs">
                    <span className="text-slate-400 text-[10px] font-bold uppercase">Barcode / SKU: </span>
                    <span className="tabular-nums font-bold text-slate-700">{selectedProductPopup.barcode}</span>
                  </div>
                )}
                {selectedProductPopup.note && (
                  <div className="text-xs bg-amber-50/80 border border-amber-200/80 text-amber-900 rounded-lg px-2 py-1">
                    <span className="text-[10px] font-bold uppercase text-amber-700">Note: </span>
                    <span className="font-medium">{selectedProductPopup.note}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Used Mobile Seller Customer & Chronological Variant History */}
            {(isUsedCategory(selectedProductPopup.category) ||
              selectedProductPopup.purchasedFrom ||
              selectedProductPopup.purchasedPhone ||
              selectedProductPopup.purchasedCustomerImage ||
              selectedUsedHistory.length > 0) && (
              canViewUsedCustomers ? (
                <div className="p-3.5 bg-purple-50/70 border border-purple-200/80 rounded-2xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[11px] font-black uppercase tracking-wider text-purple-800 flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-purple-600" />
                        Purchaser &amp; Variant History ({selectedUsedHistory.length})
                      </span>
                      <span className="text-[10.5px] text-purple-700/80 font-medium">
                        Complete purchase history showing every seller, RAM/Storage/Color variant, IMEI &amp; status
                      </span>
                    </div>
                    {canViewUsedMobiles && onOpenUsedMobiles && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedProductPopup(null);
                          onOpenUsedMobiles();
                        }}
                        className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold shrink-0 cursor-pointer transition whitespace-nowrap"
                      >
                        Used Hub
                      </button>
                    )}
                  </div>

                  {selectedUsedHistory.length > 0 ? (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {selectedUsedHistory.map((rec, rIdx) => {
                        const specs = [rec.ram, rec.storage, rec.color].filter(Boolean).join(' · ');
                        const dateStr = new Date(rec.purchasedAt).toLocaleDateString('en-PK', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        });
                        const waNum = formatPhoneNumberForWhatsApp(rec.purchasedPhone);
                        return (
                          <div
                            key={rec.id || rIdx}
                            className={`p-2.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                              rec.isSold
                                ? 'bg-slate-50/95 border-slate-200 opacity-85'
                                : 'bg-white border-purple-200/80 shadow-2xs'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0 flex-1">
                              {rec.purchasedCustomerImage ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setZoomUsedSeller({
                                      image: rec.purchasedCustomerImage!,
                                      name: rec.purchasedFrom || 'Seller Customer',
                                      phone: rec.purchasedPhone,
                                      cnic: rec.purchasedCnic,
                                    })
                                  }
                                  className="relative w-11 h-11 rounded-xl overflow-hidden border border-purple-200 shrink-0 cursor-pointer group"
                                  title="Tap to zoom Customer Photo"
                                >
                                  <img
                                    src={rec.purchasedCustomerImage}
                                    alt={rec.purchasedFrom || 'Seller Customer'}
                                    className="w-full h-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                  <span className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition">
                                    <ZoomIn className="w-3.5 h-3.5" />
                                  </span>
                                </button>
                              ) : (
                                <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center font-black text-sm shrink-0">
                                  {(rec.purchasedFrom || 'W').charAt(0).toUpperCase()}
                                </div>
                              )}

                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-black text-slate-900 truncate">
                                    #{rIdx + 1} {rec.purchasedFrom || 'Walk-in Seller'}
                                  </span>
                                  <span
                                    className={`text-[10px] font-black px-2 py-0.5 rounded-md border ${
                                      rec.isSold
                                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    }`}
                                  >
                                    {rec.isSold
                                      ? `Sold${rec.soldInvoiceNo ? ` #${rec.soldInvoiceNo}` : ''}`
                                      : 'In Stock'}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600 tabular-nums">
                                  {rec.purchasedPhone && (
                                    <a
                                      href={`tel:${rec.purchasedPhone.replace(/\s+/g, '')}`}
                                      className="inline-flex items-center gap-1 font-bold text-blue-700 hover:underline"
                                    >
                                      <Phone className="w-3 h-3" /> {rec.purchasedPhone}
                                    </a>
                                  )}
                                  {waNum && (
                                    <button
                                      type="button"
                                      onClick={() => openWhatsAppUrl(`https://wa.me/${waNum}`)}
                                      className="font-bold text-emerald-700 hover:underline cursor-pointer"
                                    >
                                      WhatsApp
                                    </button>
                                  )}
                                  {rec.purchasedCnic && (
                                    <span className="text-slate-500">CNIC: {rec.purchasedCnic}</span>
                                  )}
                                  <span className="text-slate-400">{dateStr}</span>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                  {specs && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-extrabold">
                                      <HardDrive className="w-2.5 h-2.5" />
                                      {specs}
                                    </span>
                                  )}
                                  {rec.condition && (
                                    <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                                      Cond: {rec.condition}
                                    </span>
                                  )}
                                  {rec.imei && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopyImei(rec.imei!)}
                                      className="font-mono px-2 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/80 font-semibold cursor-pointer inline-flex items-center gap-1"
                                    >
                                      IMEI: {rec.imei}
                                      <Copy className="w-2.5 h-2.5 text-blue-400" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="text-left sm:text-right shrink-0 tabular-nums border-t sm:border-t-0 pt-1.5 sm:pt-0 border-purple-100">
                              {canViewCost && rec.costPrice > 0 && (
                                <span className="block text-xs font-black text-slate-900">
                                  Cost: {currency} {rec.costPrice.toLocaleString()}
                                </span>
                              )}
                              {rec.salePrice > 0 && (
                                <span className="block text-[11px] font-bold text-emerald-700">
                                  Sale: {currency} {rec.salePrice.toLocaleString()}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="p-3 bg-slate-100 border border-slate-200 rounded-2xl flex items-center gap-2 text-xs text-slate-500 font-semibold">
                  <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>Used Mobile Seller details &amp; purchaser history restricted by Admin.</span>
                </div>
              )
            )}

            {/* Colors, RAM/Storage & IMEIs Breakdown */}
            <div className="space-y-3">
              <h5 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-600" />
                RAM / Storage, Color Variants & Dedicated IMEIs
              </h5>

              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {selectedProductPopup.variants && selectedProductPopup.variants.length > 0 ? (
                  selectedProductPopup.variants.map((v: MobileVariant, vIdx: number) => {
                    const specText = [v.ram, v.storage].filter(Boolean).join(' / ');
                    return (
                    <div key={v.id || vIdx} className="p-3 bg-white border border-slate-200 rounded-xl space-y-1.5 shadow-2xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5 flex-wrap">
                          <span className="w-5 h-5 rounded-md bg-blue-50 text-blue-600 flex items-center justify-center tabular-nums text-[10px]">
                            #{vIdx + 1}
                          </span>
                          {specText && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/80 text-[10px] font-extrabold">
                              <HardDrive className="w-2.5 h-2.5 text-indigo-600" />
                              {specText}
                            </span>
                          )}
                          <span>{v.color || (!specText ? 'Standard Variant' : 'Default Color')}</span>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="tabular-nums font-black text-blue-600 text-xs">
                            {currency} {Number(v.salePrice || selectedProductPopup.salePrice).toLocaleString()}
                            {canViewCost && v.wholesalePrice !== undefined && v.wholesalePrice !== ''
                              ? ` • WS: ${currency} ${Number(v.wholesalePrice).toLocaleString()}`
                              : ''}
                            {canViewCost && v.costPrice ? ` (Cost: ${currency} ${Number(v.costPrice).toLocaleString()})` : ''}
                          </span>
                          <span className="tabular-nums text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                            {Number(v.qty ?? 0)} units
                          </span>
                        </div>
                      </div>
                      {v.note && (
                        <div className="text-[11px] bg-amber-50/70 border border-amber-200/70 text-amber-900 px-2 py-1 rounded-lg font-medium">
                          <span className="font-bold text-amber-700">Note:</span> {v.note}
                        </div>
                      )}
                      {v.imeis && v.imeis.filter(Boolean).length > 0 && (
                        <div className="pt-1 border-t border-slate-100 flex flex-wrap gap-1">
                          {v.imeis.filter(Boolean).map((im: string, imIdx: number) => {
                            const imeiOrigin = selectedProductSupplierInfo.imeiSourceMap.get(im.trim().toLowerCase());
                            return (
                              <button
                                key={imIdx}
                                type="button"
                                onClick={() => handleCopyImei(im)}
                                className="tabular-nums text-[10px] bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer transition"
                                title={imeiOrigin ? `Click to copy IMEI · From ${imeiOrigin.partyName}${imeiOrigin.billNo ? ` (Bill #${imeiOrigin.billNo})` : ''}` : 'Click to copy IMEI'}
                              >
                                <span>IMEI: {im}</span>
                                {imeiOrigin && (
                                  <span className="text-slate-500 font-semibold">
                                    · {imeiOrigin.partyName}
                                  </span>
                                )}
                                {copiedImei === im ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3 text-blue-400" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    );
                  })
                ) : selectedProductPopup.imeis && selectedProductPopup.imeis.filter(Boolean).length > 0 ? (
                  <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                    <span className="text-xs font-bold text-slate-700 block">Registered IMEIs / Serials:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedProductPopup.imeis.filter(Boolean).map((im, imIdx) => {
                        const imeiOrigin = selectedProductSupplierInfo.imeiSourceMap.get(im.trim().toLowerCase());
                        return (
                          <button
                            key={imIdx}
                            type="button"
                            onClick={() => handleCopyImei(im)}
                            className="tabular-nums text-[10px] bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer transition"
                            title={imeiOrigin ? `Click to copy IMEI · From ${imeiOrigin.partyName}${imeiOrigin.billNo ? ` (Bill #${imeiOrigin.billNo})` : ''}` : 'Click to copy IMEI'}
                          >
                            <span>{im}</span>
                            {imeiOrigin && (
                              <span className="text-slate-500 font-semibold">
                                · {imeiOrigin.partyName}
                              </span>
                            )}
                            {copiedImei === im ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3 text-blue-400" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : selectedProductPopup.imei ? (
                  <div className="p-3 bg-white border border-slate-200 rounded-xl flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">IMEI: </span>
                    <button
                      type="button"
                      onClick={() => handleCopyImei(selectedProductPopup.imei!)}
                      className="tabular-nums text-xs text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-1 rounded flex items-center gap-1 cursor-pointer"
                    >
                      <span>{selectedProductPopup.imei}</span>
                      {selectedProductSupplierInfo.imeiSourceMap.get(selectedProductPopup.imei.trim().toLowerCase()) && (
                        <span className="text-slate-500 font-semibold">
                          · {selectedProductSupplierInfo.imeiSourceMap.get(selectedProductPopup.imei.trim().toLowerCase())?.partyName}
                        </span>
                      )}
                      {copiedImei === selectedProductPopup.imei ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <Copy className="w-3 h-3 text-blue-400" />
                      )}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 italic py-2 text-center bg-slate-50 rounded-xl">
                    No specific IMEI tracked for this product item.
                  </p>
                )}
              </div>
            </div>

            {/* Supplier / Stock Inward Source History */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <h5 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-emerald-600" />
                  Supplier / Stock Inward Source
                </h5>
                {selectedProductSupplierInfo.entries.length > 0 && (
                  <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                    {selectedProductSupplierInfo.bySupplier.length} supplier(s) · {selectedProductSupplierInfo.entries.length} inward entry
                  </span>
                )}
              </div>

              {selectedProductSupplierInfo.entries.length === 0 ? (
                <p className="text-xs text-slate-400 italic py-2.5 px-3 text-center bg-slate-50 border border-slate-200/70 rounded-xl">
                  Added directly in Inventory — no Stock Inward supplier bill linked yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {/* Supplier Totals Summary */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedProductSupplierInfo.bySupplier.map((sup, sIdx) => (
                      <div
                        key={sIdx}
                        className="px-3 py-2 bg-emerald-50/60 border border-emerald-200/80 rounded-xl flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 truncate">
                            <Building2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span className="truncate">{sup.partyName}</span>
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {sup.billCount} bill(s){(canViewCost || canViewSupplierMoney) && sup.partyPhone ? ` · ${sup.partyPhone}` : ''}
                          </div>
                        </div>
                        <span className="tabular-nums text-xs font-black text-emerald-700 shrink-0">
                          +{sup.totalQty} units
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Detailed Bill-by-Bill Inward Breakdown */}
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {selectedProductSupplierInfo.entries.map(ent => (
                      <div
                        key={ent.key}
                        className="px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-xl flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            {ent.partyName}
                            {ent.specsLabel && (
                              <span className="font-medium text-slate-500"> · {ent.specsLabel}</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums truncate">
                            Bill #{ent.billNo} · {new Date(ent.date).toLocaleDateString()}
                            {canViewCost && ent.costPrice > 0 ? ` · Cost: ${currency} ${ent.costPrice.toLocaleString()}` : ''}
                          </div>
                        </div>
                        <span className="tabular-nums font-extrabold text-slate-800 shrink-0">
                          +{ent.qty} units
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

          </div>

          {/* Floating Bottom Action Pills (No White Blur Dock) */}
          <div className="pointer-events-none fixed bottom-0 left-0 right-0 z-20 px-3 sm:px-6 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-2">
            <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                {canEdit && (isAdmin || canDelete || selectedProductPopup.status !== 'ARCHIVED') && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = selectedProductPopup;
                      setSelectedProductPopup(null);
                      onOpenEditModal(item);
                    }}
                    className="pointer-events-auto px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-extrabold text-xs rounded-full transition cursor-pointer flex items-center gap-1.5 active:scale-95 shadow-lg"
                  >
                    <Edit2 className="w-3.5 h-3.5" /> Edit Product
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = selectedProductPopup;
                      setSelectedProductPopup(null);
                      setProductToDelete(item);
                    }}
                    className="pointer-events-auto px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 font-extrabold text-xs rounded-full transition cursor-pointer flex items-center gap-1.5 active:scale-95 border border-rose-200 shadow-lg"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {canPrintOrShareInvoice && (
                  <button
                    type="button"
                    onClick={() => handleWhatsAppShareProduct(selectedProductPopup)}
                    className="pointer-events-auto px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-full shadow-lg shadow-emerald-600/25 transition cursor-pointer flex items-center gap-1.5 active:scale-95"
                  >
                    <Share2 className="w-3.5 h-3.5" /> WhatsApp Specs
                  </button>
                )}
                {canExportInventory && (
                  <button
                    type="button"
                    onClick={() => handleDownloadProductPdf(selectedProductPopup)}
                    className="pointer-events-auto px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-full shadow-lg shadow-blue-600/25 transition cursor-pointer flex items-center gap-1.5 active:scale-95"
                  >
                    <FileText className="w-3.5 h-3.5" /> PDF Specs
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedProductPopup(null)}
                  className="pointer-events-auto px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-extrabold rounded-full transition cursor-pointer active:scale-95 shadow-lg"
                >
                  Close
                </button>
              </div>
            </div>
          </div>

          {zoomUsedSeller && zoomUsedSeller.image && (
            <div
              onClick={() => setZoomUsedSeller(null)}
              className="fixed inset-0 z-[90] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
            >
              <div
                onClick={e => e.stopPropagation()}
                className="relative max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl border border-white/20"
              >
                <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100">
                  <div className="min-w-0">
                    <p className="text-xs font-black text-slate-900 truncate">{zoomUsedSeller.name}</p>
                    <p className="text-[11px] font-semibold text-slate-500 tabular-nums truncate">
                      {[zoomUsedSeller.phone, zoomUsedSeller.cnic].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setZoomUsedSeller(null)}
                    className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                    aria-label="Close preview"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="bg-slate-900 flex items-center justify-center max-h-[70dvh]">
                  <img
                    src={zoomUsedSeller.image}
                    alt={zoomUsedSeller.name}
                    className="max-w-full max-h-[70dvh] object-contain"
                    referrerPolicy="no-referrer"
                  />
                </div>
              </div>
            </div>
          )}
        </div>,
        document.body
      )}
      {/* Floating Bottom Blue Pill CTA */}
      {canAddNewProduct && (
        <button
          type="button"
          onClick={onOpenAddModal}
          className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] right-4 z-30 h-11 px-4 rounded-full bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-black text-xs tracking-wide uppercase shadow-lg shadow-blue-600/30 flex items-center gap-2 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>ADD PRODUCT</span>
        </button>
      )}

      {/* Category Management Modal with Data Safety Lock */}
      <CategoryModal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
        categories={categories}
        inventory={inventory}
        onAddCategory={onAddCategory}
        onDeleteCategory={onDeleteCategory}
        onRenameCategory={onRenameCategory}
      />

      {/* Inventory Logs, Missing Alerts & Stock Adjustments Modal */}
      {isAdjustmentsModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-2.5 sm:p-4 glass-modal-backdrop">
          <div className="glass-modal-panel animate-modal-pop rounded-2xl max-w-2xl w-full p-4 sm:p-5 space-y-3.5 max-h-[82dvh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center font-bold">
                  <History className="w-5 h-5 text-amber-600" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 text-sm sm:text-base">
                    Inventory Logs & Missing Alerts
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Added/updated items, missing field alerts (IMEI, Price, Picture), and qty adjustments
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAdjustmentsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 pb-2.5">
              <button
                type="button"
                onClick={() => setLogModalTab('activity')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  logModalTab === 'activity'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Inventory Logs & Alerts ({inventoryActivities.length})
              </button>
              <button
                type="button"
                onClick={() => setLogModalTab('adjustments')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  logModalTab === 'adjustments'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Stock Qty Adjustments ({stockAdjustments.length})
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {logModalTab === 'activity' ? (
                inventoryActivities.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 space-y-2">
                    <Clock className="w-8 h-8 mx-auto text-slate-300" />
                    <p className="font-semibold text-slate-600 text-xs">No inventory activity logs recorded yet</p>
                    <p className="text-[11px] text-slate-400">
                      Product additions, updates, and missing field alerts (IMEI / Cost / Sale / Picture) will show here.
                    </p>
                  </div>
                ) : (
                  inventoryActivities.map((act, idx) => {
                    const detailsStr = act.details || '';
                    const [baseDetails, missingPart] = detailsStr.split(' | Missing Alerts: ');
                    const hasMissing = Boolean(missingPart);

                    return (
                      <div
                        key={act.id || idx}
                        className={`p-3 rounded-xl border space-y-1.5 text-xs ${
                          hasMissing
                            ? 'bg-amber-50/60 border-amber-200'
                            : 'bg-slate-50 border-slate-200/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-900">{act.title}</span>
                          <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                            {new Date(act.timestamp).toLocaleString()}
                          </span>
                        </div>
                        {baseDetails && (
                          <p className="text-[11px] text-slate-600">{baseDetails}</p>
                        )}
                        {hasMissing && (
                          <div className="flex items-start gap-1.5 p-2 rounded-lg bg-amber-100/80 border border-amber-300/70 text-[11px] text-amber-950 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                            <span>Missing: {missingPart}</span>
                          </div>
                        )}
                      </div>
                    );
                  })
                )
              ) : stockAdjustments.length === 0 ? (
                <div className="text-center py-12 text-slate-400 space-y-2">
                  <Clock className="w-8 h-8 mx-auto text-slate-300" />
                  <p className="font-semibold text-slate-600 text-xs">No manual stock adjustments recorded yet</p>
                  <p className="text-[11px] text-slate-400">
                    Adjustments made during inventory updates (damaged, lost, correction) will appear here.
                  </p>
                </div>
              ) : (
                stockAdjustments.map((adj, idx) => (
                  <div
                    key={adj.id || idx}
                    className="p-3 bg-slate-50 border border-slate-200/80 rounded-xl space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">{adj.productName}</span>
                      <span
                        className={`tabular-nums font-bold px-2 py-0.5 rounded text-[11px] ${
                          adj.difference > 0
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {adj.difference > 0 ? `+${adj.difference}` : adj.difference} Units
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                        Reason: {adj.reason}
                      </span>
                      <span>
                        Previous: <strong>{adj.previousQty}</strong> $\rightarrow$ New: <strong>{adj.newQty}</strong>
                      </span>
                      <span>•</span>
                      <span>By: {adj.adjustedBy || 'Admin'}</span>
                      <span>•</span>
                      <span>{new Date(adj.adjustedAt).toLocaleString()}</span>
                    </div>

                    {adj.notes && (
                      <p className="text-[11px] text-slate-600 italic bg-white p-1.5 rounded border border-slate-200/60">
                        Note: {adj.notes}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setIsAdjustmentsModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                Close Log
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Option Delete Modal for Active Products */}
      {productToDelete && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-2.5 sm:p-4 glass-modal-backdrop">
          <div className="glass-modal-panel animate-modal-pop rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 max-h-[82dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center font-bold">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 text-sm sm:text-base">
                    Delete Product
                  </h3>
                  <p className="text-xs text-slate-500 font-semibold truncate max-w-[220px]">
                    {productToDelete.name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setProductToDelete(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Choose how you want to delete <strong className="text-slate-900">"{productToDelete.name}"</strong>:
            </p>

            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (productToDelete) {
                    onDeleteItem(productToDelete.id);
                    setProductToDelete(null);
                  }
                }}
                className="w-full p-3 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 rounded-xl text-left transition flex items-start gap-3 group cursor-pointer"
              >
                <div className="w-8 h-8 rounded-lg bg-amber-200/60 text-amber-800 flex items-center justify-center font-bold shrink-0 mt-0.5">
                  <Archive className="w-4 h-4" />
                </div>
                <div>
                  <div className="font-bold text-amber-900 text-xs">
                    Archive Product (Safe Soft Delete)
                  </div>
                  <div className="text-[11px] text-amber-700/90 mt-0.5">
                    Hides product from active stock list while keeping past sales & invoice records safe.
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (productToDelete) {
                    if (onPermanentDeleteItem) {
                      onPermanentDeleteItem(productToDelete.id);
                    } else {
                      onDeleteItem(productToDelete.id);
                    }
                    setProductToDelete(null);
                  }
                }}
                className="w-full p-3 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 rounded-xl text-left transition flex items-start gap-3 group cursor-pointer"
              >
                <div className="w-8 h-8 rounded-lg bg-rose-200/60 text-rose-800 flex items-center justify-center font-bold shrink-0 mt-0.5">
                  <Trash2 className="w-4 h-4 text-rose-700" />
                </div>
                <div>
                  <div className="font-extrabold text-rose-900 text-xs">
                    Permanent Delete
                  </div>
                  <div className="text-[11px] text-rose-700/90 mt-0.5">
                    Completely erases product record, IMEIs, and stock details from the database forever.
                  </div>
                </div>
              </button>
            </div>

            <div className="pt-2 flex justify-end border-t border-slate-100">
              <button
                type="button"
                onClick={() => setProductToDelete(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Direct Permanent Delete Confirmation Modal */}
      {productToPermanentDelete && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-2.5 sm:p-4 glass-modal-backdrop">
          <div className="glass-modal-panel animate-modal-pop rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 border border-rose-200/80 max-h-[82dvh] overflow-y-auto">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center font-bold shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-600" />
              </div>
              <div>
                <h3 className="font-extrabold text-slate-900 text-base">
                  Permanent Delete Confirmation
                </h3>
                <p className="text-xs text-rose-600 font-semibold">
                  This action cannot be undone!
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to <strong className="text-rose-600">permanently delete</strong> <strong className="text-slate-900">"{productToPermanentDelete.name}"</strong>?
              This product and all its saved IMEI records will be completely removed from system memory and database.
            </p>

            <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setProductToPermanentDelete(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (productToPermanentDelete) {
                    if (onPermanentDeleteItem) {
                      onPermanentDeleteItem(productToPermanentDelete.id);
                    } else {
                      onDeleteItem(productToPermanentDelete.id);
                    }
                    setProductToPermanentDelete(null);
                  }
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs rounded-xl transition shadow-md shadow-rose-600/20 cursor-pointer min-h-[40px]"
              >
                Yes, Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Camera Barcode & IMEI Scanner Modal */}
      <BarcodeScannerModal
        isOpen={isCameraScannerOpen}
        onClose={() => setIsCameraScannerOpen(false)}
        title="Scan Barcode / IMEI to Search Inventory"
        validateCode={code => {
          const lookup = lookupCodeInSoftwareRecords({
            code,
            inventory,
            imeiRecords,
            sales,
            supplierPurchases,
          });
          if (!lookup.exists) {
            return {
              valid: false,
              errorTitle: 'Record Mein Maujood Nahi',
              errorMessage: `Yeh IMEI / Barcode (${code}) hamare software record mein nahi hai!`,
            };
          }
          return true;
        }}
        onScan={code => {
          setSearch(code);
          showToast(`Searched Code: ${code}`, 'success');
        }}
      />
    </div>
  );
};

export const InventoryTab = React.memo(InventoryTabComponent);
