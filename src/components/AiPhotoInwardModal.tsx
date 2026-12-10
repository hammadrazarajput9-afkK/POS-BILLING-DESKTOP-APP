import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Camera,
  Upload,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  PackageCheck,
  PackagePlus,
  Building2,
  Receipt,
  Loader2,
  ExternalLink,
  Smartphone,
  HelpCircle,
  Check,
} from 'lucide-react';
import {
  InventoryItem,
  ImeiRecord,
  KhataCustomer,
  SaleRecord,
  SalesReturnRecord,
  SupplierPurchase,
} from '../types';
import { compressImage } from '../utils/imageCompressor';
import { CameraCaptureModal } from './CameraCaptureModal';
import { isAndroidCategory, isKeypadCategory } from './StockModal';
import { useSavedPhoneContacts } from './PhoneContactInput';
import {
  AnalyzePhotosApiResponse,
  findMatchingInventoryProduct,
  formatColorUpper,
  formatModelNameNoBrandUpper,
  matchSupplierPartyByName,
  PartyMatchOption,
  validateReviewImeisAgainstSoftware,
} from '../utils/photoInwardHelper';
import { InwardDraftItem } from './PurchasesTab';
import { useToast } from './Toast';

interface UploadedPhotoItem {
  id: string;
  dataUrl: string;
  name?: string;
}

export interface ReviewDraftRow {
  groupId: string;
  brand: string;
  modelCode: string;
  officialFullName: string;
  name: string;
  category: string;
  ram: string;
  storage: string;
  color: string;
  imeis: string[];
  costPrice: number | '';
  stickerIndices: number[];
  modelCandidates: string[];
  searchSources: Array<{ title: string; uri: string }>;
  matchedBillLine?: string;
  matchedInventory?: InventoryItem;
  inventorySuggestions: InventoryItem[];
  fromInventory: boolean;
  needsReview: boolean;
  reviewReasons: string[];
  confirmedByUser: boolean;
}

interface AiPhotoInwardModalProps {
  isOpen: boolean;
  onClose: () => void;
  currency: string;
  categories: string[];
  inventory: InventoryItem[];
  purchases: SupplierPurchase[];
  khata?: KhataCustomer[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
  initialPartyName?: string;
  onApplyToInward: (payload: {
    partyName: string;
    partyPhone?: string;
    invoiceImage?: string;
    rows: InwardDraftItem[];
  }) => void;
}

export const AiPhotoInwardModal: React.FC<AiPhotoInwardModalProps> = ({
  isOpen,
  onClose,
  currency,
  categories,
  inventory,
  purchases,
  khata = [],
  imeiRecords = [],
  sales = [],
  salesReturns = [],
  initialPartyName = '',
  onApplyToInward,
}) => {
  const { showToast } = useToast();
  const savedPhoneContacts = useSavedPhoneContacts();

  const [step, setStep] = useState<'upload' | 'review'>('upload');
  const [stickerPhotos, setStickerPhotos] = useState<UploadedPhotoItem[]>([]);
  const [billPhotos, setBillPhotos] = useState<UploadedPhotoItem[]>([]);
  const [partyInput, setPartyInput] = useState<string>(initialPartyName);
  const [selectedPartyPhone, setSelectedPartyPhone] = useState<string>('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [cameraTarget, setCameraTarget] = useState<'sticker' | 'bill' | null>(null);
  const [reviewRows, setReviewRows] = useState<ReviewDraftRow[]>([]);
  const [billItemsSummary, setBillItemsSummary] = useState<AnalyzePhotosApiResponse['billItems']>([]);
  const [zoomPhotoUrl, setZoomPhotoUrl] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPartyInput(prev => prev || initialPartyName);
    } else {
      setCameraTarget(null);
      setZoomPhotoUrl(null);
    }
  }, [isOpen, initialPartyName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleHardwareBack = (e: Event) => {
      if (cameraTarget) return;
      e.preventDefault();
      if (zoomPhotoUrl) {
        setZoomPhotoUrl(null);
        return;
      }
      onClose();
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [isOpen, cameraTarget, zoomPhotoUrl, onClose]);

  const defaultAndroidCategory = useMemo(() => {
    return (
      categories.find(c => isAndroidCategory(c) && !c.toLowerCase().includes('used')) ||
      categories.find(c => isAndroidCategory(c)) ||
      categories[0] ||
      'ANDROID'
    );
  }, [categories]);

  const defaultKeypadCategory = useMemo(() => {
    return categories.find(c => isKeypadCategory(c)) || defaultAndroidCategory;
  }, [categories, defaultAndroidCategory]);

  const partyMatchResult = useMemo(
    () =>
      matchSupplierPartyByName({
        queryName: partyInput,
        purchases,
        khata,
        savedPhoneContacts,
        sales,
        inventory,
      }),
    [partyInput, purchases, khata, savedPhoneContacts, sales, inventory]
  );

  // Auto-select matched party phone when match is exact or confident
  useEffect(() => {
    if (partyMatchResult.status === 'exact' || partyMatchResult.status === 'confident') {
      if (partyMatchResult.bestMatch?.phone) {
        setSelectedPartyPhone(partyMatchResult.bestMatch.phone);
      }
    } else if (partyMatchResult.status === 'new' || partyMatchResult.status === 'empty') {
      setSelectedPartyPhone('');
    }
  }, [partyMatchResult]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleUploadStickers = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files).slice(0, Math.max(0, 20 - stickerPhotos.length));
    if (fileArr.length === 0) {
      showToast('Maximum 20 sticker photos at a time.', 'warning');
      return;
    }

    try {
      const processed: UploadedPhotoItem[] = [];
      for (const file of fileArr) {
        const compressed = await compressImage(file, 1400, 0.85, 950_000);
        processed.push({
          id: `STK-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: compressed,
          name: file.name,
        });
      }
      setStickerPhotos(prev => [...prev, ...processed]);
      setAnalyzeError(null);
    } catch {
      showToast('Could not read one or more sticker photos.', 'error');
    }
  };

  const handleUploadBills = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files).slice(0, Math.max(0, 4 - billPhotos.length));
    if (fileArr.length === 0) {
      showToast('Maximum 4 bill photos at a time.', 'warning');
      return;
    }
    try {
      const processed: UploadedPhotoItem[] = [];
      for (const file of fileArr) {
        const compressed = await compressImage(file, 1400, 0.85, 900_000);
        processed.push({
          id: `BILL-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: compressed,
          name: file.name,
        });
      }
      setBillPhotos(prev => [...prev, ...processed]);
      setAnalyzeError(null);
    } catch {
      showToast('Could not read bill photo.', 'error');
    }
  };

  const handleCameraCapture = async (dataUrl: string) => {
    try {
      const compressed = await compressImage(dataUrl, 1400, 0.85, 950_000);
      if (cameraTarget === 'sticker') {
        setStickerPhotos(prev => [
          ...prev,
          { id: `STK-${Date.now()}`, dataUrl: compressed, name: 'Camera Capture' },
        ]);
      } else if (cameraTarget === 'bill') {
        setBillPhotos(prev => [
          ...prev,
          { id: `BILL-${Date.now()}`, dataUrl: compressed, name: 'Camera Bill' },
        ]);
      }
      setAnalyzeError(null);
    } catch {
      showToast('Failed to process captured photo.', 'error');
    } finally {
      setCameraTarget(null);
    }
  };

  const handleAnalyzePhotos = async () => {
    if (stickerPhotos.length === 0) {
      showToast('Pehle kam az kam aik box sticker photo upload karein.', 'warning');
      return;
    }

    setIsAnalyzing(true);
    setAnalyzeError(null);

    try {
      const resp = await fetch('/api/inward/analyze-photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stickerImages: stickerPhotos.map(p => ({ id: p.id, dataUrl: p.dataUrl })),
          billImages: billPhotos.map(b => ({ id: b.id, dataUrl: b.dataUrl })),
        }),
      });

      const rawText = await resp.text();
      let data: (AnalyzePhotosApiResponse & { error?: string }) | null = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        const trimmed = rawText.trim();
        if (trimmed.startsWith('<')) {
          throw new Error(
            'Backend API server (/api/inward/analyze-photos) response nahi de raha (HTML page mila). App ko refresh karein ya full-stack server URL se open karein.'
          );
        }
        throw new Error('Server se invalid response mila. Dobara try karein.');
      }

      if (!resp.ok || !data) {
        throw new Error(data?.error || `Server error (${resp.status}). Dobara try karein.`);
      }

      setBillItemsSummary(Array.isArray(data.billItems) ? data.billItems : []);

      const mappedRows: ReviewDraftRow[] = (data.groupedRows || []).map(grp => {
        const cleanModelUpper = formatModelNameNoBrandUpper(
          grp.formattedModelName || grp.modelCode,
          grp.brand
        );
        const invMatch = findMatchingInventoryProduct(cleanModelUpper, grp.brand, inventory);
        const exactInv = invMatch.exact;

        const isKeypadGuess = !grp.ram && !grp.storage && /NOKIA|VGOTEL|ITEL|CALME|SPARX|QMOBILE/i.test(grp.brand);
        const resolvedCat = exactInv
          ? categories.find(c => c.toLowerCase() === (exactInv.category || '').toLowerCase()) ||
            exactInv.category
          : isKeypadGuess
          ? defaultKeypadCategory
          : defaultAndroidCategory;

        const formattedName = exactInv ? exactInv.name : cleanModelUpper;

        return {
          groupId: grp.groupId,
          brand: grp.brand,
          modelCode: grp.modelCode,
          officialFullName: grp.officialFullName,
          name: formattedName,
          category: resolvedCat,
          ram: grp.ram || exactInv?.ram || '',
          storage: grp.storage || exactInv?.storage || '',
          color: formatColorUpper(grp.color),
          imeis: grp.imeis && grp.imeis.length > 0 ? grp.imeis : [''],
          costPrice: grp.costPrice !== null && grp.costPrice > 0 ? grp.costPrice : '',
          stickerIndices: grp.stickerIndices || [],
          modelCandidates: grp.modelCandidates || [],
          searchSources: grp.searchSources || [],
          matchedBillLine: grp.matchedBillLine,
          matchedInventory: exactInv,
          inventorySuggestions: invMatch.suggestions,
          fromInventory: Boolean(exactInv),
          needsReview: grp.needsReview,
          reviewReasons: grp.reviewReasons || [],
          confirmedByUser: !grp.needsReview,
        };
      });

      if (mappedRows.length === 0) {
        throw new Error('Photos se koi mobile sticker details nahi mil sakin. Clear photo upload karein.');
      }

      setReviewRows(mappedRows);
      setStep('review');
    } catch (err: any) {
      const msg = err?.message || 'Photo scan fail ho gaya. Dobara try karein.';
      setAnalyzeError(msg);
      showToast(msg, 'error');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const updateRowField = (idx: number, patch: Partial<ReviewDraftRow>) => {
    setReviewRows(prev => {
      const copy = [...prev];
      const next = { ...copy[idx], ...patch };
      copy[idx] = next;
      return copy;
    });
  };

  const handleModelNameChange = (idx: number, rawName: string, keepUppercaseFormat = true) => {
    const row = reviewRows[idx];
    if (!row) return;
    const formatted = keepUppercaseFormat ? formatModelNameNoBrandUpper(rawName, row.brand) : rawName;
    const invMatch = findMatchingInventoryProduct(formatted || rawName, row.brand, inventory);
    const exact = invMatch.exact;

    updateRowField(idx, {
      name: exact ? exact.name : formatted || rawName.toUpperCase(),
      matchedInventory: exact,
      inventorySuggestions: invMatch.suggestions,
      fromInventory: Boolean(exact),
      category: exact
        ? categories.find(c => c.toLowerCase() === (exact.category || '').toLowerCase()) || exact.category
        : row.category,
    });
  };

  const handlePickExistingInventory = (idx: number, inv: InventoryItem) => {
    const resolvedCat =
      categories.find(c => c.toLowerCase() === (inv.category || '').toLowerCase()) || inv.category;
    updateRowField(idx, {
      name: inv.name,
      category: resolvedCat,
      matchedInventory: inv,
      fromInventory: true,
    });
  };

  const handleApplyPartyChoice = (opt: PartyMatchOption) => {
    setPartyInput(opt.name);
    setSelectedPartyPhone(opt.phone || '');
  };

  const handleRowImeiEdit = (rowIdx: number, imeiIdx: number, val: string) => {
    const clean = val.replace(/\D/g, '').slice(0, 15);
    setReviewRows(prev => {
      const copy = [...prev];
      const row = { ...copy[rowIdx] };
      const imeis = [...row.imeis];
      imeis[imeiIdx] = clean;
      row.imeis = imeis;
      copy[rowIdx] = row;
      return copy;
    });
  };

  const handleRemoveReviewRow = (idx: number) => {
    setReviewRows(prev => prev.filter((_, i) => i !== idx));
  };

  const handleConfirmAll = async () => {
    if (reviewRows.length === 0) {
      showToast('Koi product row maujood nahi hai.', 'warning');
      return;
    }

    const finalPartyName =
      partyMatchResult.status === 'exact' || partyMatchResult.status === 'confident'
        ? partyMatchResult.bestMatch?.name || partyInput.trim()
        : partyInput.trim();

    if (!finalPartyName) {
      showToast('Supplier Party ka naam likhein (e.g. Ali Mobile).', 'warning');
      return;
    }

    for (let i = 0; i < reviewRows.length; i++) {
      const row = reviewRows[i];
      if (!row.name.trim()) {
        showToast(`Row #${i + 1}: Product Model name khali hai.`, 'error');
        return;
      }

      const otherImeis = reviewRows
        .filter((_, oIdx) => oIdx !== i)
        .flatMap(r => r.imeis);
      const imeiCheck = validateReviewImeisAgainstSoftware({
        rowImeis: row.imeis,
        allOtherDraftImeis: otherImeis,
        inventory,
        imeiRecords,
        sales,
        salesReturns,
      });

      if (!imeiCheck.valid) {
        showToast(`${row.name}: ${imeiCheck.issues[0]}`, 'error');
        return;
      }

      if (row.needsReview && !row.confirmedByUser) {
        showToast(
          `${row.name}: Unclear details check karke "Confirm" button ya checkbox ok karein.`,
          'warning'
        );
        return;
      }
    }

    let compressedBillForRecord: string | undefined;
    if (billPhotos.length > 0) {
      try {
        compressedBillForRecord = await compressImage(billPhotos[0].dataUrl, 800, 0.72, 650_000);
      } catch {
        compressedBillForRecord = billPhotos[0].dataUrl;
      }
    }

    const inwardRows: InwardDraftItem[] = reviewRows.map(row => {
      const cleanImeis = row.imeis.map(im => im.trim()).filter(Boolean);
      const cleanName = row.fromInventory
        ? row.name.trim()
        : formatModelNameNoBrandUpper(row.name, row.brand) || row.name.trim().toUpperCase();
      const cleanColor = formatColorUpper(row.color);

      return {
        name: cleanName,
        category: row.category,
        qty: Math.max(1, cleanImeis.length),
        ram: row.ram.trim(),
        storage: row.storage.trim(),
        color: cleanColor,
        costPrice: row.costPrice === '' ? '' : Number(row.costPrice),
        salePrice: '',
        wholesalePrice: '',
        imei: cleanImeis.join(', '),
        imeis: cleanImeis,
        barcode: '',
        note: '',
        fromInventory: row.fromInventory,
      };
    });

    onApplyToInward({
      partyName: finalPartyName,
      partyPhone: selectedPartyPhone || partyMatchResult.bestMatch?.phone || '',
      invoiceImage: compressedBillForRecord,
      rows: inwardRows,
    });
    onClose();
  };

  const resetAllAndClose = () => {
    setStep('upload');
    setStickerPhotos([]);
    setBillPhotos([]);
    setReviewRows([]);
    setBillItemsSummary([]);
    setAnalyzeError(null);
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[78] flex items-center justify-center p-2 sm:p-4 glass-modal-backdrop">
      <div className="glass-modal-panel animate-modal-pop rounded-3xl max-w-3xl w-full max-h-[88dvh] flex flex-col overflow-hidden relative">
        {/* Header */}
        <div className="ios-liquid-header flex items-center justify-between px-4 py-3 sm:px-5 sm:py-3.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-indigo-600 to-blue-600 text-white shadow-md shadow-indigo-600/25 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-slate-900 text-xs sm:text-sm truncate tracking-tight">
                AI Photo Stock Inward
              </h3>
              <p className="text-[10.5px] text-slate-500 truncate">
                {step === 'upload'
                  ? 'Box stickers + Bill photo + Party name → Auto Stock Inward'
                  : 'Verify extracted models, colors, IMEI 1, cost prices & party'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetAllAndClose}
            className="w-8 h-8 rounded-full bg-white/80 hover:bg-white text-slate-500 hover:text-slate-800 flex items-center justify-center transition cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
          {step === 'upload' ? (
            <>
              {/* 1. Party Name Auto-Match */}
              <div className="ios-liquid-surface p-3.5 rounded-2xl space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-extrabold text-slate-800 flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-blue-600" />
                    <span>1. Supplier / Party Name</span>
                  </label>
                  <span className="text-[10.5px] font-semibold text-slate-500">
                    Sirf naam likhein — existing party khud match hogi
                  </span>
                </div>

                <input
                  type="text"
                  value={partyInput}
                  onChange={e => setPartyInput(e.target.value)}
                  placeholder="e.g. Wahab, Ali Mobile, Khan Traders..."
                  className="w-full h-10 px-3 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-blue-600"
                />

                {partyInput.trim() && (
                  <div className="space-y-1.5">
                    {partyMatchResult.status === 'exact' || partyMatchResult.status === 'confident' ? (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <div className="min-w-0">
                            <p className="font-extrabold text-emerald-900 truncate">
                              Matched: {partyMatchResult.bestMatch?.name}
                            </p>
                            <p className="text-[10.5px] text-emerald-700">
                              {partyMatchResult.bestMatch?.source === 'supplier'
                                ? `Existing Supplier (${partyMatchResult.bestMatch.billCount} previous bill${(partyMatchResult.bestMatch.billCount || 1) > 1 ? 's' : ''})`
                                : 'Matched from saved contacts'}
                              {partyMatchResult.bestMatch?.phone ? ` · ${partyMatchResult.bestMatch.phone}` : ''}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : partyMatchResult.status === 'ambiguous' ? (
                      <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 space-y-1.5">
                        <p className="text-[11px] font-bold text-amber-900 flex items-center gap-1.5">
                          <HelpCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          <span>Ek se zyada parties match ho rahi hain — select karein:</span>
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {partyMatchResult.candidates.map((cand, cIdx) => (
                            <button
                              key={cIdx}
                              type="button"
                              onClick={() => handleApplyPartyChoice(cand)}
                              className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-blue-50 border border-amber-300 text-[11px] font-bold text-slate-800 cursor-pointer transition"
                            >
                              {cand.name}
                              {cand.phone ? ` (${cand.phone})` : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-[11px] font-semibold text-blue-800 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span>
                          &ldquo;{partyInput.trim()}&rdquo; existing parties mein nahi mili — nayi supplier party ke tor par add hogi.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Box Sticker Photos */}
              <div className="ios-liquid-surface p-3.5 rounded-2xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                      <Smartphone className="w-4 h-4 text-indigo-600" />
                      <span>2. Mobile Box Sticker Photos ({stickerPhotos.length}/20)</span>
                    </h4>
                    <p className="text-[10.5px] text-slate-500 mt-0.5">
                      Model code online search hoga, sirf 1st IMEI, RAM/ROM aur ALL-CAPS Color pick hoga
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCameraTarget('sticker')}
                      className="h-9 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Camera</span>
                    </button>

                    <label className="h-9 px-3 rounded-xl bg-white hover:bg-slate-50 border border-indigo-300 text-indigo-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Photos</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={e => {
                          handleUploadStickers(e.target.files);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                {stickerPhotos.length === 0 ? (
                  <label className="block border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer transition">
                    <Upload className="w-7 h-7 text-indigo-500 mx-auto mb-1.5" />
                    <p className="text-xs font-bold text-slate-700">
                      Tap to select one or multiple box sticker photos
                    </p>
                    <p className="text-[10.5px] text-slate-500 mt-0.5">
                      Same model + RAM/ROM + Color boxes automatically combine ho kar Qty ban jayenge
                    </p>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={e => {
                        handleUploadStickers(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                  </label>
                ) : (
                  <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                    {stickerPhotos.map((p, idx) => (
                      <div
                        key={p.id}
                        className="relative group rounded-xl overflow-hidden border border-slate-200 bg-slate-900 aspect-square"
                      >
                        <img
                          src={p.dataUrl}
                          alt={`Sticker #${idx + 1}`}
                          onClick={() => setZoomPhotoUrl(p.dataUrl)}
                          className="w-full h-full object-cover cursor-pointer"
                        />
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-[9.5px] font-bold">
                          #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setStickerPhotos(prev => prev.filter(item => item.id !== p.id))
                          }
                          className="absolute top-1 right-1 w-6 h-6 rounded-full bg-rose-600 text-white flex items-center justify-center shadow cursor-pointer"
                          title="Remove photo"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 3. Optional Supplier Bill Photo (Cost Price Only) */}
              <div className="ios-liquid-surface p-3.5 rounded-2xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                      <Receipt className="w-4 h-4 text-emerald-600" />
                      <span>3. Supplier Bill Photo (Cost Price Only)</span>
                    </h4>
                    <p className="text-[10.5px] text-slate-500 mt-0.5">
                      Bill se sirf Cost Price read hogi — Sale aur Wholesale aap apni marzi se daal sakte hain
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCameraTarget('bill')}
                      className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Bill Camera</span>
                    </button>

                    <label className="h-9 px-3 rounded-xl bg-white hover:bg-slate-50 border border-emerald-300 text-emerald-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Bill</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={e => {
                          handleUploadBills(e.target.files);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                {billPhotos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {billPhotos.map((b, idx) => (
                      <div
                        key={b.id}
                        className="relative w-20 h-20 rounded-xl overflow-hidden border border-emerald-300 bg-slate-900"
                      >
                        <img
                          src={b.dataUrl}
                          alt={`Bill #${idx + 1}`}
                          onClick={() => setZoomPhotoUrl(b.dataUrl)}
                          className="w-full h-full object-cover cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() => setBillPhotos(prev => prev.filter(item => item.id !== b.id))}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {analyzeError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{analyzeError}</span>
                </div>
              )}
            </>
          ) : (
            <>
              {/* STEP 2: REVIEW & CONFIRM */}
              {/* Party Confirmation Strip */}
              <div className="ios-liquid-surface p-3 rounded-2xl space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <input
                      type="text"
                      value={partyInput}
                      onChange={e => setPartyInput(e.target.value)}
                      placeholder="Supplier / Party Name *"
                      className="flex-1 min-w-[140px] h-8.5 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-extrabold text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  {partyMatchResult.status === 'exact' || partyMatchResult.status === 'confident' ? (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                      Matched: {partyMatchResult.bestMatch?.name}
                    </span>
                  ) : partyMatchResult.status === 'ambiguous' ? (
                    <span className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg">
                      Select Party Match Below
                    </span>
                  ) : (
                    <span className="text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg">
                      New Party
                    </span>
                  )}
                </div>

                {partyMatchResult.status === 'ambiguous' && partyMatchResult.candidates.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
                    <span className="text-[10.5px] font-bold text-amber-800">Did you mean:</span>
                    {partyMatchResult.candidates.map((cand, cIdx) => (
                      <button
                        key={cIdx}
                        type="button"
                        onClick={() => handleApplyPartyChoice(cand)}
                        className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-[11px] font-bold text-slate-800 cursor-pointer"
                      >
                        {cand.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Bill Items Extracted Summary (if bill uploaded) */}
              {billItemsSummary.length > 0 && (
                <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-1">
                  <p className="text-[11px] font-extrabold text-emerald-900 flex items-center gap-1.5">
                    <Receipt className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Bill Cost Prices Detected ({billItemsSummary.length} lines):</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {billItemsSummary.map((b, bIdx) => (
                      <span
                        key={bIdx}
                        className="px-2 py-0.5 rounded-lg bg-white border border-emerald-200 text-[10.5px] font-bold text-slate-700"
                      >
                        {b.rawName}
                        {b.ramHint || b.storageHint ? ` (${b.ramHint}/${b.storageHint})` : ''}:{' '}
                        {b.costPrice !== null ? (
                          <strong className="text-emerald-700">
                            {currency} {b.costPrice.toLocaleString()}
                          </strong>
                        ) : (
                          <strong className="text-rose-600">Unclear</strong>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Grouped Product Review Cards */}
              <div className="space-y-3">
                {reviewRows.map((row, idx) => {
                  const otherImeis = reviewRows
                    .filter((_, oIdx) => oIdx !== idx)
                    .flatMap(r => r.imeis);
                  const imeiCheck = validateReviewImeisAgainstSoftware({
                    rowImeis: row.imeis,
                    allOtherDraftImeis: otherImeis,
                    inventory,
                    imeiRecords,
                    sales,
                    salesReturns,
                  });
                  const hasIssue = row.needsReview || !imeiCheck.valid || !row.name.trim() || !row.color.trim();

                  return (
                    <div
                      key={row.groupId}
                      className={`p-3.5 rounded-2xl border space-y-2.5 ${
                        hasIssue && !row.confirmedByUser
                          ? 'bg-amber-50/60 border-amber-300'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      {/* Top Status & Existing vs New Badge */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.fromInventory ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 text-[10.5px] font-extrabold">
                              <PackageCheck className="w-3.5 h-3.5" />
                              Existing Product Match ({row.matchedInventory?.category})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-100 text-blue-800 text-[10.5px] font-extrabold">
                              <PackagePlus className="w-3.5 h-3.5" />
                              New Product (Auto-Add)
                            </span>
                          )}

                          {row.brand && row.modelCode && (
                            <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600 text-[10px] font-bold">
                              Box: {row.brand} {row.modelCode}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-800 text-[10.5px] font-extrabold tabular-nums">
                            Qty: {row.imeis.length}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveReviewRow(idx)}
                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Remove row"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Review Questions / Unclear Alert */}
                      {(row.reviewReasons.length > 0 || !imeiCheck.valid) && (
                        <div className="p-2.5 rounded-xl bg-amber-100/80 border border-amber-300 text-[11px] font-bold text-amber-950 space-y-1">
                          <div className="flex items-center gap-1.5 text-amber-900">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>Check &amp; Confirm Required:</span>
                          </div>
                          <ul className="list-disc pl-4 space-y-0.5 font-semibold text-amber-900">
                            {row.reviewReasons.map((r, rIdx) => (
                              <li key={`rr-${rIdx}`}>{r}</li>
                            ))}
                            {imeiCheck.issues.map((imErr, iIdx) => (
                              <li key={`im-${iIdx}`} className="text-rose-700">
                                {imErr}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Search Candidate Model Picker if uncertain */}
                      {row.modelCandidates.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10.5px] font-bold text-slate-600">
                            Search suggestions:
                          </span>
                          {row.modelCandidates.map((cand, cIdx) => (
                            <button
                              key={cIdx}
                              type="button"
                              onClick={() => handleModelNameChange(idx, cand, true)}
                              className={`px-2 py-1 rounded-lg text-[10.5px] font-extrabold border cursor-pointer transition ${
                                formatModelNameNoBrandUpper(row.name, row.brand) === cand
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-indigo-50'
                              }`}
                            >
                              {cand}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Close Inventory Suggestions if not auto-matched */}
                      {!row.fromInventory && row.inventorySuggestions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10.5px] font-bold text-slate-600">
                            Similar in Inventory:
                          </span>
                          {row.inventorySuggestions.map(inv => (
                            <button
                              key={inv.id}
                              type="button"
                              onClick={() => handlePickExistingInventory(idx, inv)}
                              className="px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-[10.5px] font-bold text-emerald-800 cursor-pointer"
                            >
                              Link: {inv.name}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Editable Model, Category, RAM, ROM, Color, Cost Price */}
                      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                        <div className="col-span-2">
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Model Name (No Brand, ALL CAPS) *
                          </label>
                          <input
                            type="text"
                            value={row.name}
                            onChange={e => handleModelNameChange(idx, e.target.value, false)}
                            onBlur={e => {
                              if (!row.fromInventory) {
                                handleModelNameChange(idx, e.target.value, true);
                              }
                            }}
                            className="w-full h-8.5 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-extrabold text-slate-900 uppercase focus:outline-none focus:border-blue-600"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Category
                          </label>
                          <select
                            value={row.category}
                            onChange={e =>
                              updateRowField(idx, {
                                category: e.target.value,
                                fromInventory: row.matchedInventory
                                  ? row.matchedInventory.category === e.target.value
                                  : false,
                              })
                            }
                            className="w-full h-8.5 px-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-600"
                          >
                            {categories.map(cat => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            RAM / ROM
                          </label>
                          <div className="flex gap-1">
                            <input
                              type="text"
                              placeholder="4GB"
                              value={row.ram}
                              onChange={e =>
                                updateRowField(idx, { ram: e.target.value.toUpperCase() })
                              }
                              className="w-1/2 h-8.5 px-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-bold text-center uppercase"
                            />
                            <input
                              type="text"
                              placeholder="128GB"
                              value={row.storage}
                              onChange={e =>
                                updateRowField(idx, { storage: e.target.value.toUpperCase() })
                              }
                              className="w-1/2 h-8.5 px-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-bold text-center uppercase"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Color (ALL CAPS) *
                          </label>
                          <input
                            type="text"
                            placeholder="FORGE ORANGE"
                            value={row.color}
                            onChange={e =>
                              updateRowField(idx, { color: e.target.value.toUpperCase() })
                            }
                            className="w-full h-8.5 px-2 bg-white border border-slate-200 rounded-lg text-xs font-extrabold text-slate-900 uppercase focus:outline-none focus:border-purple-500"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-blue-700 mb-0.5">
                            Cost Price ({currency})
                          </label>
                          <input
                            type="number"
                            min="0"
                            placeholder="From bill"
                            value={row.costPrice}
                            onChange={e =>
                              updateRowField(idx, {
                                costPrice: e.target.value === '' ? '' : Number(e.target.value),
                              })
                            }
                            className={`w-full h-8.5 px-2 bg-white border rounded-lg text-xs font-extrabold tabular-nums focus:outline-none focus:border-blue-600 ${
                              billPhotos.length > 0 && row.costPrice === ''
                                ? 'border-amber-400 bg-amber-50/40'
                                : 'border-slate-200 text-blue-700'
                            }`}
                          />
                        </div>
                      </div>

                      {/* 1st IMEIs with Sticker Thumbnail Reference */}
                      <div className="space-y-1.5">
                        <span className="text-[10.5px] font-bold text-slate-600 block">
                          1st IMEIs ({row.imeis.length}) — Tap photo thumbnail to verify sticker:
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {row.imeis.map((im, imIdx) => {
                            const photoIdx = row.stickerIndices[imIdx];
                            const thumb =
                              photoIdx !== undefined ? stickerPhotos[photoIdx]?.dataUrl : undefined;
                            const isValidLen = /^\d{15}$/.test(im.trim());
                            return (
                              <div
                                key={imIdx}
                                className={`flex items-center gap-1.5 p-1.5 rounded-xl border ${
                                  isValidLen
                                    ? 'bg-slate-50 border-slate-200'
                                    : 'bg-rose-50 border-rose-300'
                                }`}
                              >
                                {thumb && (
                                  <button
                                    type="button"
                                    onClick={() => setZoomPhotoUrl(thumb)}
                                    className="w-7 h-7 rounded-lg overflow-hidden border border-slate-300 shrink-0 cursor-pointer"
                                    title={`View sticker photo #${(photoIdx ?? 0) + 1}`}
                                  >
                                    <img
                                      src={thumb}
                                      alt="Sticker"
                                      className="w-full h-full object-cover"
                                    />
                                  </button>
                                )}
                                <span className="text-[10px] font-bold text-slate-400 shrink-0">
                                  #{imIdx + 1}
                                </span>
                                <input
                                  type="text"
                                  maxLength={15}
                                  value={im}
                                  onChange={e => handleRowImeiEdit(idx, imIdx, e.target.value)}
                                  placeholder="15-digit IMEI 1"
                                  className="flex-1 min-w-0 text-xs font-bold tabular-nums bg-transparent focus:outline-none text-slate-900"
                                />
                                {isValidLen ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                ) : (
                                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Search Sources & Explicit Confirmation Checkbox */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                        <div className="flex flex-wrap items-center gap-2">
                          {row.searchSources.slice(0, 2).map((src, sIdx) => (
                            <a
                              key={sIdx}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-600 hover:underline max-w-[200px] truncate"
                            >
                              <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">{src.title || 'Source'}</span>
                            </a>
                          ))}
                        </div>

                        {row.needsReview && (
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-900 cursor-pointer bg-amber-100 px-2.5 py-1 rounded-lg">
                            <input
                              type="checkbox"
                              checked={row.confirmedByUser}
                              onChange={e =>
                                updateRowField(idx, { confirmedByUser: e.target.checked })
                              }
                              className="w-3.5 h-3.5 accent-amber-700"
                            />
                            <span>Details Verified &amp; Confirmed</span>
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="ios-liquid-dock flex items-center justify-between gap-2 px-4 py-3 sm:px-5 shrink-0">
          {step === 'upload' ? (
            <>
              <button
                type="button"
                onClick={resetAllAndClose}
                className="ios-liquid-chip px-3.5 py-2 text-slate-700 text-xs font-bold rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isAnalyzing || stickerPhotos.length === 0}
                onClick={handleAnalyzePhotos}
                className="px-4 py-2 bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 disabled:opacity-50 text-white text-xs font-extrabold rounded-xl shadow-md shadow-indigo-600/25 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Reading Stickers &amp; Searching Models...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Scan {stickerPhotos.length} Sticker{stickerPhotos.length === 1 ? '' : 's'}</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setStep('upload')}
                className="ios-liquid-chip px-3.5 py-2 text-slate-700 text-xs font-bold rounded-xl cursor-pointer"
              >
                Back to Photos
              </button>
              <button
                type="button"
                onClick={handleConfirmAll}
                className="px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-extrabold rounded-xl shadow-md shadow-emerald-600/25 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Add to Stock Inward ({reviewRows.length})</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Camera Modal */}
      <CameraCaptureModal
        isOpen={cameraTarget !== null}
        onClose={() => setCameraTarget(null)}
        onCapture={handleCameraCapture}
        title={
          cameraTarget === 'sticker'
            ? 'Capture Box Bottom Sticker'
            : 'Capture Supplier Bill Photo'
        }
      />

      {/* Fullscreen Photo Zoom */}
      {zoomPhotoUrl && (
        <div
          onClick={() => setZoomPhotoUrl(null)}
          className="fixed inset-0 z-[99] bg-black/90 flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setZoomPhotoUrl(null)}
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={zoomPhotoUrl}
            alt="Sticker zoom"
            className="max-w-full max-h-[85dvh] object-contain rounded-xl"
            onClick={e => e.stopPropagation()}
          />
        </div>
      )}
    </div>,
    document.body
  );
};
