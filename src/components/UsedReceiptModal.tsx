import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Printer,
  Share2,
  FileText,
  Edit,
  Copy,
  Check,
  Store,
  Smartphone,
  ShieldCheck,
  Calendar,
  User,
  Wrench,
  Phone,
  ZoomIn,
  CreditCard,
  History,
  HardDrive,
  Lock,
} from 'lucide-react';
import {
  ImeiRecord,
  InventoryItem,
  MobileVariant,
  SaleRecord,
  SalesReturnRecord,
  ShopSettings,
  SupplierPurchase,
  UsedPurchaseRecord,
} from '../types';
import { useToast } from './Toast';
import { extractItemImeis, getActiveSoldImeiMap, isUsedCategory } from '../utils/imeiManager';
import { formatPhoneNumberForWhatsApp, openWhatsAppUrl } from '../utils/whatsappInvoice';

interface UsedReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  item: InventoryItem | null;
  variant?: MobileVariant | null;
  settings: ShopSettings;
  supplierPurchases?: SupplierPurchase[];
  inventory?: InventoryItem[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
  canViewCost?: boolean;
  canViewUsedCustomers?: boolean;
  canPrintOrShareInvoice?: boolean;
  onEditItem?: (item: InventoryItem) => void;
}

interface ModelPurchaserHistoryEntry {
  key: string;
  purchasedFrom: string;
  purchasedPhone: string;
  purchasedCnic: string;
  purchasedCustomerImage: string;
  ram: string;
  storage: string;
  color: string;
  condition: string;
  imei: string;
  costPrice: number;
  salePrice: number;
  note: string;
  purchasedAt: string;
  isSold: boolean;
  soldInvoiceNo?: string;
}

const normalizeUsedBaseModel = (name?: string): string =>
  (name || '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

export const UsedReceiptModal: React.FC<UsedReceiptModalProps> = ({
  isOpen,
  onClose,
  item,
  variant = null,
  settings,
  supplierPurchases = [],
  inventory = [],
  imeiRecords = [],
  sales = [],
  salesReturns = [],
  canViewCost = true,
  canViewUsedCustomers = true,
  canPrintOrShareInvoice = true,
  onEditItem,
}) => {
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);
  const [zoomPhoto, setZoomPhoto] = useState<{
    image: string;
    name: string;
    phone?: string;
    cnic?: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setZoomPhoto(null);
      return;
    }
    const handleHardwareBack = (e: Event) => {
      e.preventDefault();
      if (zoomPhoto) {
        setZoomPhoto(null);
        return;
      }
      onClose();
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [isOpen, zoomPhoto, onClose]);

  const modelHistoryRecords = useMemo<ModelPurchaserHistoryEntry[]>(() => {
    if (!item) return [];
    const targetBase = normalizeUsedBaseModel(item.name);
    if (!targetBase) return [];

    const activeSoldMap = getActiveSoldImeiMap({ imeiRecords, sales, salesReturns });
    const sourceItems = inventory.length > 0 ? inventory : [item];
    const matchingItems = sourceItems.filter(
      inv =>
        (inv.id === item.id || isUsedCategory(inv.category)) &&
        normalizeUsedBaseModel(inv.name) === targetBase
    );
    if (!matchingItems.some(inv => inv.id === item.id)) {
      matchingItems.unshift(item);
    }

    const result: ModelPurchaserHistoryEntry[] = [];
    const seenKeys = new Set<string>();

    const pushEntry = (rec: ModelPurchaserHistoryEntry, dedupToken: string) => {
      if (seenKeys.has(dedupToken)) return;
      seenKeys.add(dedupToken);
      result.push(rec);
    };

    for (const inv of matchingItems) {
      const invStockIsZero = (Number(inv.qty) || 0) <= 0 || inv.status === 'ARCHIVED';
      const historyList: UsedPurchaseRecord[] = Array.isArray(inv.usedPurchaseHistory)
        ? inv.usedPurchaseHistory
        : [];

      // 1. Explicit usedPurchaseHistory entries
      historyList.forEach((h, hIdx) => {
        const imeiClean = (h.imei || '').trim();
        const soldMeta = imeiClean ? activeSoldMap.get(imeiClean.toLowerCase()) : undefined;
        const matchedVar = h.variantId
          ? (inv.variants || []).find(v => v.id === h.variantId)
          : undefined;
        const varIsZero = matchedVar ? (Number(matchedVar.qty) || 0) <= 0 : invStockIsZero;
        const isSold = Boolean(soldMeta) || (historyList.length === 1 && invStockIsZero) || (matchedVar ? varIsZero : false);
        const dedup = imeiClean
          ? `imei:${imeiClean.toLowerCase()}`
          : h.variantId
          ? `var:${inv.id}:${h.variantId}`
          : `hist:${inv.id}:${h.id || hIdx}`;

        pushEntry(
          {
            key: `${inv.id}-h-${h.id || hIdx}`,
            purchasedFrom: (h.purchasedFrom || inv.purchasedFrom || 'Walk-in Seller').trim(),
            purchasedPhone: (h.purchasedPhone || inv.purchasedPhone || '').trim(),
            purchasedCnic: (h.purchasedCnic || inv.purchasedCnic || '').trim(),
            purchasedCustomerImage: h.purchasedCustomerImage || inv.purchasedCustomerImage || '',
            ram: (h.ram || inv.ram || '').trim(),
            storage: (h.storage || inv.storage || '').trim(),
            color: (h.color || inv.color || '').trim(),
            condition: (h.condition || inv.condition || '').trim(),
            imei: imeiClean,
            costPrice: Number(h.costPrice ?? inv.costPrice) || 0,
            salePrice: Number(h.salePrice ?? inv.salePrice) || 0,
            note: (h.note || '').trim(),
            purchasedAt: h.purchasedAt || inv.createdAt || new Date().toISOString(),
            isSold,
            soldInvoiceNo: soldMeta?.invoiceNo,
          },
          dedup
        );
      });

      // 2. Fallback from variants & item-level seller fields if not already covered
      if (inv.variants && inv.variants.length > 0) {
        inv.variants.forEach((v, vIdx) => {
          const vImeis = (v.imeis || []).map(s => s.trim()).filter(Boolean);
          const primaryImei = vImeis[0] || '';
          const soldMeta = primaryImei ? activeSoldMap.get(primaryImei.toLowerCase()) : undefined;
          const vQty = Math.max(0, Number(v.qty) || 0);
          const isSold = Boolean(soldMeta) || vQty <= 0 || invStockIsZero;
          const dedup = primaryImei
            ? `imei:${primaryImei.toLowerCase()}`
            : `var:${inv.id}:${v.id || vIdx}`;

          pushEntry(
            {
              key: `${inv.id}-v-${v.id || vIdx}`,
              purchasedFrom: (v.purchasedFrom || inv.purchasedFrom || 'Walk-in Seller').trim(),
              purchasedPhone: (v.purchasedPhone || inv.purchasedPhone || '').trim(),
              purchasedCnic: (v.purchasedCnic || inv.purchasedCnic || '').trim(),
              purchasedCustomerImage: v.purchasedCustomerImage || inv.purchasedCustomerImage || '',
              ram: (v.ram || inv.ram || '').trim(),
              storage: (v.storage || inv.storage || '').trim(),
              color: (v.color || inv.color || '').trim(),
              condition: (v.condition || inv.condition || '').trim(),
              imei: vImeis.join(', '),
              costPrice:
                v.costPrice !== '' && v.costPrice !== undefined
                  ? Number(v.costPrice) || 0
                  : Number(inv.costPrice) || 0,
              salePrice:
                v.salePrice !== '' && v.salePrice !== undefined
                  ? Number(v.salePrice) || 0
                  : Number(inv.salePrice) || 0,
              note: (v.note || inv.note || '').trim(),
              purchasedAt: v.purchasedAt || inv.createdAt || new Date().toISOString(),
              isSold,
              soldInvoiceNo: soldMeta?.invoiceNo,
            },
            dedup
          );
        });
      } else {
        const itemImeis = extractItemImeis(inv);
        const primaryImei = itemImeis[0] || '';
        const soldMeta = primaryImei ? activeSoldMap.get(primaryImei.toLowerCase()) : undefined;
        const dedup = primaryImei
          ? `imei:${primaryImei.toLowerCase()}`
          : `item:${inv.id}`;

        pushEntry(
          {
            key: `item-${inv.id}`,
            purchasedFrom: (inv.purchasedFrom || 'Walk-in Seller').trim(),
            purchasedPhone: (inv.purchasedPhone || '').trim(),
            purchasedCnic: (inv.purchasedCnic || '').trim(),
            purchasedCustomerImage: inv.purchasedCustomerImage || '',
            ram: (inv.ram || '').trim(),
            storage: (inv.storage || '').trim(),
            color: (inv.color || '').trim(),
            condition: (inv.condition || '').trim(),
            imei: itemImeis.join(', '),
            costPrice: Number(inv.costPrice) || 0,
            salePrice: Number(inv.salePrice) || 0,
            note: (inv.note || '').trim(),
            purchasedAt: inv.createdAt || new Date().toISOString(),
            isSold: Boolean(soldMeta) || invStockIsZero,
            soldInvoiceNo: soldMeta?.invoiceNo,
          },
          dedup
        );
      }
    }

    return result.sort(
      (a, b) => new Date(b.purchasedAt).getTime() - new Date(a.purchasedAt).getTime()
    );
  }, [item, inventory, imeiRecords, sales, salesReturns]);

  if (!isOpen || !item) return null;

  const currency = settings.currency || 'Rs';
  const shopName = settings.shopName || 'Mobile Store';
  const shopPhone = settings.phone || '';
  const shopAddress = settings.address || '';
  const logoSrc = settings.logo || settings.shopLogo;

  const itemImeis = variant
    ? (variant.imeis || []).map(s => s.trim()).filter(Boolean)
    : extractItemImeis(item);
  const itemImeiSet = new Set(itemImeis.map(i => i.toLowerCase()));
  const cleanItemBase = item.name.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();

  // Match supplier/party purchase record via IMEI, barcode, or exact name + category
  const matchedPurchase = supplierPurchases.find(p => {
    if (!p || p.status === 'REVERSED') return false;
    return (p.items || []).some(pi => {
      const piImeis = [
        ...(pi.imeis || []),
        ...(pi.imei ? pi.imei.split(',').map(s => s.trim()) : []),
      ].filter(Boolean);
      if (piImeis.some(im => itemImeiSet.has(im.toLowerCase()))) return true;
      if (!variant && item.barcode && pi.barcode && pi.barcode.toLowerCase() === item.barcode.toLowerCase()) return true;
      const piBase = (pi.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      return !variant && piBase === cleanItemBase && (pi.category || '').toLowerCase() === (item.category || '').toLowerCase();
    });
  });

  const matchedPurchaseItem = matchedPurchase?.items?.find(pi => {
    const piImeis = [
      ...(pi.imeis || []),
      ...(pi.imei ? pi.imei.split(',').map(s => s.trim()) : []),
    ].filter(Boolean);
    if (piImeis.some(im => itemImeiSet.has(im.toLowerCase()))) return true;
    const piBase = (pi.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    return piBase === cleanItemBase;
  });

  const partyName =
    variant?.purchasedFrom?.trim() ||
    item.purchasedFrom?.trim() ||
    matchedPurchase?.partyName ||
    'Direct / Walk-in Seller';
  const partyPhone =
    variant?.purchasedPhone?.trim() ||
    item.purchasedPhone?.trim() ||
    matchedPurchase?.partyPhone ||
    '';
  const partyCnic = variant?.purchasedCnic?.trim() || item.purchasedCnic?.trim() || '';
  const partyPhoto = variant?.purchasedCustomerImage || item.purchasedCustomerImage || '';
  const purchaseDate =
    variant?.purchasedAt || matchedPurchase?.date || item.createdAt || new Date().toISOString();
  const slipNo =
    matchedPurchase?.billNo ||
    `USED-${(variant?.id || item.id || '').slice(-6).toUpperCase() || 'SLIP'}`;

  const specsLabel = variant
    ? [variant.ram || item.ram, variant.storage || item.storage, variant.color || item.color].filter(Boolean).join(' • ')
    : [item.ram, item.storage, item.color].filter(Boolean).join(' • ');
  const conditionLabel = variant
    ? variant.condition || item.condition || ''
    : item.condition || item.variants?.find(v => v.condition)?.condition || '';

  const variantCost =
    variant && variant.costPrice !== '' && variant.costPrice !== undefined
      ? Number(variant.costPrice)
      : undefined;
  const unitCost =
    variantCost !== undefined && !isNaN(variantCost) && variantCost > 0
      ? variantCost
      : Number(matchedPurchaseItem?.costPrice ?? item.costPrice) || 0;
  const qty = variant
    ? Math.max(0, Number(variant.qty) || 0)
    : Math.max(0, Number(item.qty) || 0);
  const billingQty = Math.max(1, qty);
  const totalCost = unitCost * billingQty;
  const displayNote = variant ? (variant.note || item.note) : item.note;

  const formattedDate = new Date(purchaseDate).toLocaleDateString('en-PK', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const formattedTime = new Date(purchaseDate).toLocaleTimeString('en-PK', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const buildSlipText = () => {
    const lines = [
      `*USED MOBILE PURCHASE SLIP - ${shopName}*`,
      `Slip #: ${slipNo}`,
      `Date: ${formattedDate} ${formattedTime}`,
      ...(canViewUsedCustomers
        ? [
            `Purchased From: ${partyName}${partyPhone ? ` (${partyPhone})` : ''}`,
            ...(partyCnic ? [`CNIC / ID: ${partyCnic}`] : []),
          ]
        : []),
      `--------------------------------`,
      `*Device:* ${item.name}`,
      ...(specsLabel ? [`*Specs:* ${specsLabel}`] : []),
      ...(conditionLabel ? [`*Condition:* ${conditionLabel}`] : []),
      `*Category:* ${item.category}`,
      `*Qty:* ${billingQty} Pcs`,
      ...(itemImeis.length > 0 ? [`*IMEI:* ${itemImeis.join(', ')}`] : []),
      ...(displayNote ? [`*Note:* ${displayNote}`] : []),
      ...(canViewCost
        ? [
            `--------------------------------`,
            `*Purchase Cost:* ${currency} ${unitCost.toLocaleString()} x ${billingQty}`,
            `*TOTAL PAID:* ${currency} ${totalCost.toLocaleString()}`,
          ]
        : []),
    ];
    return lines.join('\n');
  };

  const handlePrint = () => {
    if (!canPrintOrShareInvoice) {
      showToast('Printing receipts is restricted by Admin', 'error');
      return;
    }
    window.print();
    showToast('Printing used device purchase slip...', 'success');
  };

  const handleCopySlip = () => {
    if (!canPrintOrShareInvoice) {
      showToast('Copying/sharing receipts is restricted by Admin', 'error');
      return;
    }
    navigator.clipboard.writeText(buildSlipText());
    setCopied(true);
    showToast('Purchase slip copied to clipboard', 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareWhatsApp = async () => {
    if (!canPrintOrShareInvoice) {
      showToast('Sharing receipts on WhatsApp is restricted by Admin', 'error');
      return;
    }
    const text = buildSlipText();
    const navAny = navigator as Navigator & { share?: (data?: ShareData) => Promise<void> };
    const waPhone = canViewUsedCustomers ? formatPhoneNumberForWhatsApp(partyPhone) : '';

    if (waPhone) {
      openWhatsAppUrl(`https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`);
      showToast('Opening WhatsApp to share slip', 'success');
      return;
    }

    if (navAny.share) {
      try {
        await navAny.share({
          title: `Used Device Slip #${slipNo} - ${shopName}`,
          text,
        });
        showToast('Purchase slip shared!', 'success');
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }

    openWhatsAppUrl(`https://wa.me/?text=${encodeURIComponent(text)}`);
    showToast('Opening WhatsApp to share slip', 'success');
  };

  const handleEditClick = () => {
    if (onEditItem) {
      onClose();
      onEditItem(item);
    }
  };

  return (
    <div
      id="invoice-modal-backdrop"
      className="fixed inset-0 z-[55] flex items-center justify-center glass-modal-backdrop animate-fade-in p-2 sm:p-4 print:static print:block print:p-0 print:bg-white"
    >
      <div className="w-full max-w-md glass-modal-panel rounded-3xl flex flex-col shadow-2xl overflow-hidden animate-modal-pop max-h-[90dvh] relative print:max-h-none print:shadow-none print:rounded-none print:border-none">
        {/* Ambient Liquid Glows */}
        <div className="no-print pointer-events-none absolute -top-14 -right-12 w-44 h-44 rounded-full opacity-55" style={{ background: 'radial-gradient(circle, rgba(56,189,248,0.18) 0%, transparent 70%)' }} aria-hidden="true" />
        <div className="no-print pointer-events-none absolute -bottom-14 -left-12 w-44 h-44 rounded-full opacity-45" style={{ background: 'radial-gradient(circle, rgba(167,139,250,0.16) 0%, transparent 70%)' }} aria-hidden="true" />

        {/* Frosted Liquid Modal Header (Hidden on Print) */}
        <div className="no-print ios-liquid-header relative z-10 px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <FileText className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-slate-900 truncate">
                Used Mobile Purchase Receipt
              </h3>
              <p className="text-[11px] font-medium text-slate-500 truncate">
                Slip #{slipNo} · {qty <= 0 ? 'Sold / Out' : `${qty} In Stock`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full ios-liquid-chip text-slate-600 hover:text-slate-900 flex items-center justify-center cursor-pointer transition shrink-0"
            aria-label="Close receipt"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Printable Invoice-Style Slip Body */}
        <div
          id="printable-purchase-area"
          className="relative z-10 flex-1 overflow-y-auto p-4 sm:p-5 space-y-3.5 bg-white/80 text-slate-900 tabular-nums"
        >
          {/* Shop Header */}
          <div className="text-center pb-3 border-b border-dashed border-slate-300 space-y-1">
            {logoSrc ? (
              <img
                src={logoSrc}
                alt={shopName}
                className="w-12 h-12 rounded-xl object-contain mx-auto mb-1 border border-slate-200"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto mb-1">
                <Store className="w-5 h-5" />
              </div>
            )}
            <h2 className="text-base sm:text-lg font-black uppercase tracking-wide text-slate-950">
              {shopName}
            </h2>
            {shopAddress && <p className="text-[11px] text-slate-500">{shopAddress}</p>}
            {shopPhone && <p className="text-[11px] font-semibold text-slate-600">Ph: {shopPhone}</p>}
            <div className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-black uppercase tracking-wider px-3 py-0.5 rounded-full mt-1.5">
              Used Mobile Purchase Slip · #{slipNo}
            </div>
          </div>

          {/* Purchase Party, Customer Photo & Date Meta Box */}
          {canViewUsedCustomers ? (
            <div className="ios-liquid-surface rounded-2xl p-3 space-y-2.5 text-xs">
              <div className="flex items-center gap-3">
                {partyPhoto ? (
                  <button
                    type="button"
                    onClick={() =>
                      setZoomPhoto({
                        image: partyPhoto,
                        name: partyName,
                        phone: partyPhone,
                        cnic: partyCnic,
                      })
                    }
                    className="relative w-14 h-14 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shrink-0 group cursor-pointer shadow-xs"
                    title="Tap to view Customer Photo"
                  >
                    <img
                      src={partyPhoto}
                      alt={partyName}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                    <span className="no-print absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition">
                      <ZoomIn className="w-4 h-4" />
                    </span>
                  </button>
                ) : (
                  <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center shrink-0">
                    <User className="w-5 h-5" />
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-0.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Seller / Customer Details
                  </span>
                  <span className="font-black text-slate-900 text-sm block truncate">
                    {partyName}
                  </span>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
                    {partyPhone && (
                      <a
                        href={`tel:${partyPhone.replace(/\s+/g, '')}`}
                        onClick={e => e.stopPropagation()}
                        className="inline-flex items-center gap-1 font-bold text-blue-700 hover:underline"
                      >
                        <Phone className="w-3 h-3 shrink-0" />
                        <span>{partyPhone}</span>
                      </a>
                    )}
                    {partyCnic && (
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
                        <CreditCard className="w-3 h-3 shrink-0 text-slate-400" />
                        <span>{partyCnic}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                <span className="text-slate-500 font-medium inline-flex items-center gap-1.5 shrink-0">
                  <Calendar className="w-3.5 h-3.5 text-blue-600" /> Purchase Date:
                </span>
                <span className="font-bold text-slate-800">
                  {formattedDate} · {formattedTime}
                </span>
              </div>
            </div>
          ) : (
            <div className="ios-liquid-surface rounded-2xl p-3 flex items-center justify-between gap-2 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Lock className="w-3.5 h-3.5 text-slate-400" /> Seller customer details restricted by Admin
              </span>
              <span className="font-bold text-slate-700">{formattedDate}</span>
            </div>
          )}

          {/* Device Details Table (Like Invoice Items) */}
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="bg-slate-100/90 px-3 py-2 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <span>Device Details</span>
              <span>{canViewCost ? `Cost (${currency})` : `Sale (${currency})`}</span>
            </div>

            <div className="p-3 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Smartphone className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="font-black text-slate-900 text-sm">{item.name}</span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200/70 px-2 py-0.5 rounded">
                      {item.category}
                    </span>
                    {specsLabel && (
                      <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded">
                        {specsLabel}
                      </span>
                    )}
                    {conditionLabel && (
                      <span
                        className={`text-[10px] font-extrabold px-2 py-0.5 rounded border inline-flex items-center gap-1 ${
                          conditionLabel === 'Repairable'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {conditionLabel === 'Repairable' ? (
                          <Wrench className="w-2.5 h-2.5" />
                        ) : (
                          <ShieldCheck className="w-2.5 h-2.5" />
                        )}
                        Cond: {conditionLabel}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-500">
                    {canViewCost
                      ? `Qty: ${billingQty} ${billingQty === 1 ? 'Unit' : 'Units'} × ${currency} ${unitCost.toLocaleString()}`
                      : `Qty: ${qty} ${qty === 1 ? 'Unit' : 'Units'} In Stock`}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-black text-slate-900 text-sm block">
                    {canViewCost
                      ? `${currency} ${totalCost.toLocaleString()}`
                      : `${currency} ${(Number(variant?.salePrice ?? item.salePrice) || 0).toLocaleString()}`}
                  </span>
                </div>
              </div>

              {/* IMEI Numbers */}
              {itemImeis.length > 0 && (
                <div className="pt-2 border-t border-dashed border-slate-200">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 block mb-1">
                    IMEI / Serial Numbers ({itemImeis.length})
                  </span>
                  <div className="bg-slate-50 border border-slate-200/70 p-2 rounded-lg space-y-0.5">
                    {itemImeis.map((im, idx) => (
                      <div key={idx} className="font-mono text-[11px] font-semibold text-slate-800">
                        #{idx + 1}: {im}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Notes if present */}
              {displayNote && (
                <div className="pt-2 border-t border-dashed border-slate-200 text-[11px]">
                  <span className="font-bold text-slate-500">Note: </span>
                  <span className="font-medium text-slate-800">{displayNote}</span>
                </div>
              )}
            </div>
          </div>

          {/* Total Purchase Cost Strip */}
          {canViewCost && (
            <div className="bg-slate-900 text-white rounded-2xl p-3.5 flex items-center justify-between shadow-sm">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 block">
                  Total Purchase Cost
                </span>
                <span className="text-[11px] text-slate-400">
                  {billingQty} {billingQty === 1 ? 'Piece' : 'Pieces'} Inward Cost
                </span>
              </div>
              <span className="text-xl font-black text-white">
                {currency} {totalCost.toLocaleString()}
              </span>
            </div>
          )}

          {/* Complete Chronological Purchaser & Variant History for this Model */}
          {canViewUsedCustomers && modelHistoryRecords.length > 0 && (
            <div className="no-print border border-purple-200/80 bg-purple-50/40 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-black uppercase tracking-wider text-purple-800 inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-purple-600" />
                  All Purchasers &amp; Variant History ({modelHistoryRecords.length})
                </span>
                <span className="text-[10px] font-bold text-purple-600">
                  {modelHistoryRecords.filter(r => !r.isSold).length} In Stock
                </span>
              </div>

              <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                {modelHistoryRecords.map((rec, idx) => {
                  const recDate = new Date(rec.purchasedAt).toLocaleDateString('en-PK', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  });
                  const specChips = [rec.ram, rec.storage, rec.color].filter(Boolean).join(' · ');
                  const waRecPhone = formatPhoneNumberForWhatsApp(rec.purchasedPhone);
                  return (
                    <div
                      key={rec.key}
                      className={`p-2.5 rounded-xl border text-[11px] space-y-1.5 ${
                        rec.isSold
                          ? 'bg-slate-50/90 border-slate-200 opacity-85'
                          : 'bg-white border-purple-200/80 shadow-2xs'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {rec.purchasedCustomerImage ? (
                            <button
                              type="button"
                              onClick={() =>
                                setZoomPhoto({
                                  image: rec.purchasedCustomerImage,
                                  name: rec.purchasedFrom,
                                  phone: rec.purchasedPhone,
                                  cnic: rec.purchasedCnic,
                                })
                              }
                              className="w-9 h-9 rounded-lg overflow-hidden border border-purple-200 shrink-0 cursor-pointer"
                              title="Tap to zoom Seller Photo"
                            >
                              <img
                                src={rec.purchasedCustomerImage}
                                alt={rec.purchasedFrom}
                                className="w-full h-full object-cover"
                                referrerPolicy="no-referrer"
                              />
                            </button>
                          ) : (
                            <div className="w-8 h-8 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center font-black text-xs shrink-0">
                              {(rec.purchasedFrom || 'W').charAt(0).toUpperCase()}
                            </div>
                          )}

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-black text-slate-900 truncate">
                                #{idx + 1} {rec.purchasedFrom}
                              </span>
                              <span
                                className={`text-[9.5px] font-black px-1.5 py-0.2 rounded-md border ${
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
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-600 mt-0.5">
                              {rec.purchasedPhone && (
                                <a
                                  href={`tel:${rec.purchasedPhone.replace(/\s+/g, '')}`}
                                  onClick={e => e.stopPropagation()}
                                  className="font-bold text-blue-700 hover:underline inline-flex items-center gap-0.5"
                                >
                                  <Phone className="w-2.5 h-2.5" />
                                  {rec.purchasedPhone}
                                </a>
                              )}
                              {waRecPhone && (
                                <button
                                  type="button"
                                  onClick={() => openWhatsAppUrl(`https://wa.me/${waRecPhone}`)}
                                  className="font-bold text-emerald-700 hover:underline cursor-pointer"
                                >
                                  WA
                                </button>
                              )}
                              {rec.purchasedCnic && <span>CNIC: {rec.purchasedCnic}</span>}
                              <span className="text-slate-400">{recDate}</span>
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0 tabular-nums">
                          {canViewCost && rec.costPrice > 0 && (
                            <span className="block text-[10.5px] font-black text-slate-800">
                              Cost: {currency} {rec.costPrice.toLocaleString()}
                            </span>
                          )}
                          {rec.salePrice > 0 && (
                            <span className="block text-[10px] font-bold text-emerald-700">
                              Sale: {currency} {rec.salePrice.toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        {specChips && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-extrabold">
                            <HardDrive className="w-2.5 h-2.5" />
                            {specChips}
                          </span>
                        )}
                        {rec.condition && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                            {rec.condition}
                          </span>
                        )}
                        {rec.imei && (
                          <span className="font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80 font-semibold">
                            IMEI: {rec.imei}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="text-center text-[10px] text-slate-400 pt-1 border-t border-dashed border-slate-200">
            Verified Used Mobile Inward Record · {shopName}
          </div>
        </div>

        {/* Bottom Invoice-Style Action Bar (Fluid Liquid Dock) */}
        <div className="no-print ios-liquid-dock relative z-10 p-3 sm:p-4 grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
          {onEditItem && (
            <button
              type="button"
              onClick={handleEditClick}
              className="py-2.5 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <Edit className="w-3.5 h-3.5" /> Edit
            </button>
          )}
          {canPrintOrShareInvoice && (
            <>
              <button
                type="button"
                onClick={handleCopySlip}
                className="py-2.5 px-3 rounded-xl ios-liquid-chip text-slate-700 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={handleShareWhatsApp}
                className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-extrabold shadow-md shadow-emerald-600/20 flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <Share2 className="w-3.5 h-3.5" /> Share
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-extrabold shadow-md shadow-blue-600/20 flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <Printer className="w-3.5 h-3.5" /> Print
              </button>
            </>
          )}
        </div>
      </div>

      {/* Customer Photo Zoom Lightbox */}
      {zoomPhoto && zoomPhoto.image && (
        <div
          onClick={() => setZoomPhoto(null)}
          className="no-print fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="relative max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl border border-white/20"
          >
            <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100">
              <div className="min-w-0">
                <p className="text-xs font-black text-slate-900 truncate">{zoomPhoto.name}</p>
                <p className="text-[11px] font-semibold text-slate-500 tabular-nums truncate">
                  {[zoomPhoto.phone, zoomPhoto.cnic].filter(Boolean).join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomPhoto(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-900 flex items-center justify-center max-h-[70dvh]">
              <img
                src={zoomPhoto.image}
                alt={zoomPhoto.name}
                className="max-w-full max-h-[70dvh] object-contain"
                referrerPolicy="no-referrer"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
