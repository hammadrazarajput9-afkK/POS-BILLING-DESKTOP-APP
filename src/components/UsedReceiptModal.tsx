import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { InventoryItem, MobileVariant, ShopSettings, SupplierPurchase } from '../types';
import { useToast } from './Toast';
import { extractItemImeis } from '../utils/imeiManager';

interface UsedReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  item: InventoryItem | null;
  variant?: MobileVariant | null;
  settings: ShopSettings;
  supplierPurchases?: SupplierPurchase[];
  onEditItem?: (item: InventoryItem) => void;
}

export const UsedReceiptModal: React.FC<UsedReceiptModalProps> = ({
  isOpen,
  onClose,
  item,
  variant = null,
  settings,
  supplierPurchases = [],
  onEditItem,
}) => {
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);
  const [zoomCustomerPhoto, setZoomCustomerPhoto] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setZoomCustomerPhoto(false);
      return;
    }
    const handleHardwareBack = (e: Event) => {
      e.preventDefault();
      if (zoomCustomerPhoto) {
        setZoomCustomerPhoto(false);
        return;
      }
      onClose();
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [isOpen, zoomCustomerPhoto, onClose]);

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
    item.purchasedFrom?.trim() ||
    matchedPurchase?.partyName ||
    'Direct / Walk-in Seller';
  const partyPhone =
    item.purchasedPhone?.trim() ||
    matchedPurchase?.partyPhone ||
    '';
  const partyCnic = item.purchasedCnic?.trim() || '';
  const partyPhoto = item.purchasedCustomerImage || '';
  const purchaseDate = matchedPurchase?.date || item.createdAt || new Date().toISOString();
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
    ? Math.max(1, Number(variant.qty) || 1)
    : Math.max(1, Number(item.qty) || 1);
  const totalCost = unitCost * qty;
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
      `Purchased From: ${partyName}${partyPhone ? ` (${partyPhone})` : ''}`,
      ...(partyCnic ? [`CNIC / ID: ${partyCnic}`] : []),
      `--------------------------------`,
      `*Device:* ${item.name}`,
      ...(specsLabel ? [`*Specs:* ${specsLabel}`] : []),
      ...(conditionLabel ? [`*Condition:* ${conditionLabel}`] : []),
      `*Category:* ${item.category}`,
      `*Qty:* ${qty} Pcs`,
      ...(itemImeis.length > 0 ? [`*IMEI:* ${itemImeis.join(', ')}`] : []),
      ...(displayNote ? [`*Note:* ${displayNote}`] : []),
      `--------------------------------`,
      `*Purchase Cost:* ${currency} ${unitCost.toLocaleString()} x ${qty}`,
      `*TOTAL PAID:* ${currency} ${totalCost.toLocaleString()}`,
    ];
    return lines.join('\n');
  };

  const handlePrint = () => {
    window.print();
    showToast('Printing used device purchase slip...', 'success');
  };

  const handleCopySlip = () => {
    navigator.clipboard.writeText(buildSlipText());
    setCopied(true);
    showToast('Purchase slip copied to clipboard', 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareWhatsApp = async () => {
    const text = buildSlipText();
    const navAny = navigator as Navigator & { share?: (data?: ShareData) => Promise<void> };
    const cleanPhone = partyPhone.replace(/[^\d]/g, '');
    const waPhone = cleanPhone.startsWith('0') && cleanPhone.length === 11
      ? `92${cleanPhone.slice(1)}`
      : cleanPhone;

    if (waPhone) {
      const link = document.createElement('a');
      link.href = `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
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

    const link = document.createElement('a');
    link.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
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
                Slip #{slipNo} · Cost Record Only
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
          <div className="ios-liquid-surface rounded-2xl p-3 space-y-2.5 text-xs">
            <div className="flex items-center gap-3">
              {partyPhoto ? (
                <button
                  type="button"
                  onClick={() => setZoomCustomerPhoto(true)}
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

          {/* Device Details Table (Like Invoice Items) */}
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="bg-slate-100/90 px-3 py-2 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <span>Device Details</span>
              <span>Cost ({currency})</span>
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
                    Qty: {qty} {qty === 1 ? 'Unit' : 'Units'} × {currency} {unitCost.toLocaleString()}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-black text-slate-900 text-sm block">
                    {currency} {totalCost.toLocaleString()}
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

          {/* Total Purchase Cost Strip (Strictly NO Sale Price) */}
          <div className="bg-slate-900 text-white rounded-2xl p-3.5 flex items-center justify-between shadow-sm">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 block">
                Total Purchase Cost
              </span>
              <span className="text-[11px] text-slate-400">
                {qty} {qty === 1 ? 'Piece' : 'Pieces'} Inward Cost
              </span>
            </div>
            <span className="text-xl font-black text-white">
              {currency} {totalCost.toLocaleString()}
            </span>
          </div>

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
        </div>
      </div>

      {/* Customer Photo Zoom Lightbox */}
      {zoomCustomerPhoto && partyPhoto && (
        <div
          onClick={() => setZoomCustomerPhoto(false)}
          className="no-print fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="relative max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl border border-white/20"
          >
            <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100">
              <div className="min-w-0">
                <p className="text-xs font-black text-slate-900 truncate">{partyName}</p>
                {partyPhone && (
                  <p className="text-[11px] font-semibold text-slate-500 tabular-nums">{partyPhone}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setZoomCustomerPhoto(false)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-slate-900 flex items-center justify-center max-h-[70dvh]">
              <img
                src={partyPhoto}
                alt={partyName}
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
