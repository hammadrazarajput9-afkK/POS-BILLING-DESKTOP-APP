import { InventoryItem, ImeiRecord, SaleRecord, SupplierPurchase, SalesReturnRecord } from '../types';

export const MAX_SINGLE_IMEI_LENGTH = 17;

/**
 * Sanitizes a single IMEI box value so it strictly contains at most 1 IMEI.
 * Removes spaces, commas, newlines, tabs, semicolons, and caps length.
 */
export function sanitizeSingleImei(raw: string): string {
  const cleaned = (raw || '').toString().replace(/[^0-9a-zA-Z]/g, '');
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned) && cleaned.length > 16) {
    return cleaned.slice(0, 15);
  }
  return cleaned.slice(0, MAX_SINGLE_IMEI_LENGTH);
}

/**
 * Extracts individual IMEI tokens from pasted/scanned input.
 * Splits by commas, whitespace, newlines, semicolons, AND chunks back-to-back
 * continuous 15-digit numeric barcode scanner streams into separate 15-digit IMEIs.
 */
export function extractScannedImeiTokens(raw: string): string[] {
  const roughParts = (raw || '')
    .toString()
    .split(/[\r\n\t,;|/\s]+/)
    .map(p => p.replace(/[^0-9a-zA-Z]/g, ''))
    .filter(Boolean);

  const tokens: string[] = [];
  for (const part of roughParts) {
    if (/^\d{16,}$/.test(part)) {
      // Scanner concatenated multiple 15-digit IMEIs without separator
      for (let i = 0; i < part.length; i += 15) {
        const chunk = part.slice(i, i + 15);
        if (chunk) tokens.push(chunk);
      }
    } else if (part.length > MAX_SINGLE_IMEI_LENGTH) {
      // Long alphanumeric scan burst: take standard 15-char chunk if starts with 15 digits, else 17-char chunks
      if (/^\d{15}/.test(part)) {
        tokens.push(part.slice(0, 15));
        const rest = part.slice(15);
        if (rest) tokens.push(...extractScannedImeiTokens(rest));
      } else {
        for (let i = 0; i < part.length; i += MAX_SINGLE_IMEI_LENGTH) {
          const chunk = part.slice(i, i + MAX_SINGLE_IMEI_LENGTH);
          if (chunk) tokens.push(chunk);
        }
      }
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

/**
 * Enforces strict "1 Box = 1 IMEI" across all IMEI input boxes.
 * If a scanner or user enters/pastes a second IMEI (via delimiter or >15 digits),
 * keeps only 1 IMEI in `targetIndex` and overflows extra IMEIs into subsequent boxes.
 */
export function distributeImeiInput({
  rawValue,
  currentImeis,
  targetIndex,
}: {
  rawValue: string;
  currentImeis: string[];
  targetIndex: number;
}): {
  nextImeis: string[];
  focusIndex: number | null;
  overflowCount: number;
  multipleDetected: boolean;
  singleTruncated: boolean;
} {
  const prevVal = (currentImeis[targetIndex] || '').trim();
  const nextImeis = [...currentImeis];
  while (nextImeis.length <= targetIndex) nextImeis.push('');

  const cleanedRaw = (rawValue || '').replace(/[\r\n\t]/g, '');

  // Case 1: Box already held a full 15-digit IMEI and new characters were appended at the end (no Enter from scanner)
  if (
    /^\d{15}$/.test(prevVal) &&
    cleanedRaw.length > 15 &&
    cleanedRaw.startsWith(prevVal)
  ) {
    const trailingRaw = cleanedRaw.slice(15);
    const trailingTokens = extractScannedImeiTokens(trailingRaw);
    nextImeis[targetIndex] = prevVal;

    if (trailingTokens.length === 0) {
      return {
        nextImeis,
        focusIndex: targetIndex + 1 < nextImeis.length ? targetIndex + 1 : null,
        overflowCount: 0,
        multipleDetected: false,
        singleTruncated: true,
      };
    }

    let overflowCount = 0;
    let lastFilled = targetIndex;
    for (let i = 0; i < trailingTokens.length; i++) {
      const destIdx = targetIndex + 1 + i;
      if (destIdx < nextImeis.length) {
        nextImeis[destIdx] = sanitizeSingleImei(trailingTokens[i]);
        lastFilled = destIdx;
      } else {
        overflowCount += 1;
      }
    }

    return {
      nextImeis,
      focusIndex: lastFilled < nextImeis.length ? lastFilled : null,
      overflowCount,
      multipleDetected: trailingTokens.length > 0 && overflowCount === 0,
      singleTruncated: overflowCount > 0,
    };
  }

  // Case 2: Multiple tokens separated by space/comma/newline OR continuous 16+ digit scan
  const hasDelimiter = /[\r\n\t,;|/\s]/.test(cleanedRaw.trim());
  const tokens = extractScannedImeiTokens(cleanedRaw);

  if (tokens.length > 1) {
    let overflowCount = 0;
    let lastFilled = targetIndex;
    for (let i = 0; i < tokens.length; i++) {
      const destIdx = targetIndex + i;
      if (destIdx < nextImeis.length) {
        nextImeis[destIdx] = sanitizeSingleImei(tokens[i]);
        lastFilled = destIdx;
      } else {
        overflowCount += 1;
      }
    }
    const nextFocus = lastFilled + 1 < nextImeis.length ? lastFilled + 1 : null;
    return {
      nextImeis,
      focusIndex: nextFocus,
      overflowCount,
      multipleDetected: true,
      singleTruncated: overflowCount > 0,
    };
  }

  // Case 3: Single IMEI entry — strip invalid/separator chars & cap strictly to 1 IMEI
  const single = sanitizeSingleImei(tokens[0] || '');
  const rawAlnum = cleanedRaw.replace(/[^0-9a-zA-Z]/g, '');
  const wasTruncated = rawAlnum.length > single.length || (hasDelimiter && single.length > 0);
  nextImeis[targetIndex] = single;

  return {
    nextImeis,
    focusIndex: null,
    overflowCount: wasTruncated && rawAlnum.length > single.length ? 1 : 0,
    multipleDetected: false,
    singleTruncated: wasTruncated && rawAlnum.length > single.length,
  };
}

/**
 * Extracts and sanitizes all IMEIs from an item (both .imeis array and .imei string).
 */
export function extractItemImeis(item: {
  imei?: string;
  imeis?: string[];
  selectedImeis?: string[];
  variants?: { imeis?: string[] }[];
}): string[] {
  const result = new Set<string>();

  if (Array.isArray(item.imeis)) {
    for (const im of item.imeis) {
      const clean = (im || '').toString().trim();
      if (clean) result.add(clean);
    }
  }

  if (Array.isArray(item.selectedImeis)) {
    for (const im of item.selectedImeis) {
      const clean = (im || '').toString().trim();
      if (clean) result.add(clean);
    }
  }

  if (item.imei) {
    const parts = item.imei.split(',').map(s => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (p) result.add(p);
    }
  }

  if (Array.isArray(item.variants)) {
    for (const v of item.variants) {
      if (Array.isArray(v?.imeis)) {
        for (const im of v.imeis) {
          const clean = (im || '').toString().trim();
          if (clean) result.add(clean);
        }
      }
    }
  }

  return Array.from(result);
}

export interface ImeiValidationResult {
  valid: boolean;
  error?: string;
  duplicateImei?: string;
}

/**
 * Validates IMEIs before adding, editing, purchasing, or importing.
 * 
 * Rules:
 * 1. An IMEI box must hold strictly 1 IMEI (no multiple IMEIs or >17 chars in a single box).
 * 2. An IMEI must not exist as available stock in multiple products.
 *    If it already exists in inventory: "This IMEI already exists in inventory."
 * 3. If it was already sold: "This IMEI has already been sold."
 * 4. Duplicate IMEIs within the same form/input list are blocked.
 * 5. Cross-checks sales returns to prevent re-entering returned stock as new items.
 */
export function cleanCategoryDisplayName(cat?: string): string {
  return String(cat || '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[\s\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+/g, ' ')
    .trim();
}

export function normalizeCategoryKey(cat?: string): string {
  return cleanCategoryDisplayName(cat).toLowerCase();
}

const normalizeCategoryToken = (cat?: string): string =>
  cleanCategoryDisplayName(cat)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function isUsedAndroidCategory(cat?: string): boolean {
  const c = normalizeCategoryToken(cat);
  if (!c) return false;
  return (c.includes('used') && c.includes('android')) || c === 'usedandroid';
}

export function isUsedCategory(cat?: string): boolean {
  const c = normalizeCategoryToken(cat);
  if (!c) return false;
  return (
    c.includes('used') ||
    c.includes('2nd hand') ||
    c.includes('second hand') ||
    c.includes('pre owned') ||
    c.includes('preowned') ||
    c.includes('refurbished')
  );
}

/**
 * Resolves the active Used Mobile category from existing user categories (e.g. "USED ANDROID", "Used Mobile")
 * so adding a used mobile defaults to the user's exact existing category instead of creating duplicates.
 */
export function resolveUsedCategoryName(
  categories: string[] = [],
  fallbackName: string = 'USED ANDROID'
): string {
  const cleanList = (categories || []).map(c => cleanCategoryDisplayName(c)).filter(Boolean);
  const exactCleanUpper = cleanList.find(c => c === 'USED ANDROID');
  if (exactCleanUpper) return exactCleanUpper;

  const exactUsedAndroid = cleanList.find(c => {
    const n = normalizeCategoryToken(c);
    return n === 'used android' || n === 'usedandroid';
  });
  if (exactUsedAndroid) return exactUsedAndroid;

  const anyUsedAndroid = cleanList.find(c => isUsedAndroidCategory(c));
  if (anyUsedAndroid) return anyUsedAndroid;

  const exactUsedMobile = cleanList.find(c => {
    const n = normalizeCategoryToken(c);
    return n === 'used mobile' || n === 'used mobiles' || n === 'used phone' || n === 'used phones';
  });
  if (exactUsedMobile) return exactUsedMobile;

  const anyUsed = cleanList.find(c => isUsedCategory(c));
  if (anyUsed) return anyUsed;

  return cleanCategoryDisplayName(fallbackName) || 'USED ANDROID';
}

/**
 * Merges visually-identical duplicate categories (especially zero-width/NBSP/whitespace/case duplicates
 * of Used Android) into a single canonical category across categories, inventory, imeiRecords, and purchases
 * without deleting any item or category.
 */
export function canonicalizeUsedCategoriesData<
  T extends {
    categories?: string[];
    inventory?: InventoryItem[];
    imeiRecords?: ImeiRecord[];
    supplierPurchases?: SupplierPurchase[];
  }
>(
  data: T
): { changed: boolean; canonicalUsedAndroid?: string; nextData: T } {
  const cats = Array.isArray(data.categories) ? data.categories : [];
  const inv = Array.isArray(data.inventory) ? data.inventory : [];
  const imeiRecs = Array.isArray(data.imeiRecords) ? data.imeiRecords : [];
  const purchases = Array.isArray(data.supplierPurchases) ? data.supplierPurchases : [];

  // Count frequencies of exact cleaned Used Android labels across inventory & categories
  const usedLabelCounts = new Map<string, number>();
  const recordUsedLabel = (raw?: string, weight = 1) => {
    const cleaned = cleanCategoryDisplayName(raw);
    if (!cleaned || !isUsedAndroidCategory(cleaned)) return;
    usedLabelCounts.set(cleaned, (usedLabelCounts.get(cleaned) || 0) + weight);
  };
  cats.forEach(c => recordUsedLabel(c, 2));
  inv.forEach(i => recordUsedLabel(i?.category, 3));
  imeiRecs.forEach(r => recordUsedLabel(r?.category, 1));
  purchases.forEach(p => (p?.items || []).forEach(pi => recordUsedLabel(pi?.category, 1)));

  let canonicalUsedAndroid: string | undefined;
  if (usedLabelCounts.size > 0) {
    const entries = Array.from(usedLabelCounts.entries());
    // Prefer exact token 'used android' or 'usedandroid', preferring uppercase or higher frequency
    entries.sort((a, b) => {
      const aExact = normalizeCategoryToken(a[0]) === 'used android' || normalizeCategoryToken(a[0]) === 'usedandroid' ? 1 : 0;
      const bExact = normalizeCategoryToken(b[0]) === 'used android' || normalizeCategoryToken(b[0]) === 'usedandroid' ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      if (b[1] !== a[1]) return b[1] - a[1];
      if (a[0] === 'USED ANDROID') return -1;
      if (b[0] === 'USED ANDROID') return 1;
      return a[0].length - b[0].length;
    });
    canonicalUsedAndroid = entries[0]?.[0];
  }

  // Canonicalize category list first
  const seenKeys = new Set<string>();
  const canonicalDisplayByKey = new Map<string, string>();
  const nextCategories: string[] = [];

  for (const rawCat of cats) {
    let cleaned = cleanCategoryDisplayName(rawCat);
    if (!cleaned) continue;
    if (canonicalUsedAndroid && isUsedAndroidCategory(cleaned)) {
      cleaned = canonicalUsedAndroid;
    }
    const key = normalizeCategoryKey(cleaned);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    canonicalDisplayByKey.set(key, cleaned);
    nextCategories.push(cleaned);
  }

  const resolveCatLabel = (rawCat?: string): string | undefined => {
    if (!rawCat) return rawCat;
    const cleaned = cleanCategoryDisplayName(rawCat);
    if (!cleaned) return rawCat;
    if (canonicalUsedAndroid && isUsedAndroidCategory(cleaned)) {
      return canonicalUsedAndroid;
    }
    const key = normalizeCategoryKey(cleaned);
    return canonicalDisplayByKey.get(key) || cleaned;
  };

  let changed =
    nextCategories.length !== cats.length ||
    nextCategories.some((c, idx) => c !== cats[idx]);

  const nextInventory = inv.map(item => {
    const resolved = resolveCatLabel(item.category);
    if (resolved && resolved !== item.category) {
      changed = true;
      return { ...item, category: resolved };
    }
    return item;
  });

  const nextImeiRecords = imeiRecs.map(rec => {
    const resolved = resolveCatLabel(rec.category);
    if (resolved && resolved !== rec.category) {
      changed = true;
      return { ...rec, category: resolved };
    }
    return rec;
  });

  const nextPurchases = purchases.map(pur => {
    if (!Array.isArray(pur.items)) return pur;
    let itemsChanged = false;
    const nextItems = pur.items.map(pi => {
      const resolved = resolveCatLabel(pi.category);
      if (resolved && resolved !== pi.category) {
        itemsChanged = true;
        return { ...pi, category: resolved };
      }
      return pi;
    });
    if (!itemsChanged) return pur;
    changed = true;
    return { ...pur, items: nextItems };
  });

  if (!changed) {
    return { changed: false, canonicalUsedAndroid, nextData: data };
  }

  return {
    changed: true,
    canonicalUsedAndroid,
    nextData: {
      ...data,
      categories: nextCategories,
      inventory: nextInventory,
      imeiRecords: nextImeiRecords,
      supplierPurchases: nextPurchases,
    },
  };
}

export interface PriceHierarchyValidationResult {
  valid: boolean;
  error?: string;
  invalidField?: 'cost' | 'wholesale' | 'sale';
}

/**
 * Enforces strict price hierarchy: Cost Price < Wholesale Price < Sale Price.
 * Checks each pair whenever both numeric values are provided.
 */
export function validatePriceHierarchy({
  costPrice,
  wholesalePrice,
  salePrice,
  label,
}: {
  costPrice: number | '' | undefined | null;
  wholesalePrice?: number | '' | undefined | null;
  salePrice?: number | '' | undefined | null;
  label?: string;
}): PriceHierarchyValidationResult {
  const prefix = label ? `${label}: ` : '';
  const hasCost =
    costPrice !== '' &&
    costPrice !== undefined &&
    costPrice !== null &&
    Number.isFinite(Number(costPrice));
  const hasWs =
    wholesalePrice !== '' &&
    wholesalePrice !== undefined &&
    wholesalePrice !== null &&
    Number.isFinite(Number(wholesalePrice));
  const hasSale =
    salePrice !== '' &&
    salePrice !== undefined &&
    salePrice !== null &&
    Number.isFinite(Number(salePrice));

  const cost = hasCost ? Number(costPrice) : 0;
  const ws = hasWs ? Number(wholesalePrice) : 0;
  const sale = hasSale ? Number(salePrice) : 0;

  if (hasCost && cost < 0) {
    return { valid: false, invalidField: 'cost', error: `${prefix}Cost Price cannot be negative.` };
  }
  if (hasWs && ws < 0) {
    return { valid: false, invalidField: 'wholesale', error: `${prefix}Wholesale Price cannot be negative.` };
  }
  if (hasSale && sale < 0) {
    return { valid: false, invalidField: 'sale', error: `${prefix}Sale Price cannot be negative.` };
  }

  if (hasCost && hasWs && ws <= cost) {
    return {
      valid: false,
      invalidField: 'wholesale',
      error: `${prefix}Wholesale Price (${ws.toLocaleString()}) must be strictly greater than Cost Price (${cost.toLocaleString()}).`,
    };
  }
  if (hasCost && hasSale && sale <= cost) {
    return {
      valid: false,
      invalidField: 'sale',
      error: `${prefix}Sale Price (${sale.toLocaleString()}) must be strictly greater than Cost Price (${cost.toLocaleString()}).`,
    };
  }
  if (hasWs && hasSale && sale <= ws) {
    return {
      valid: false,
      invalidField: 'sale',
      error: `${prefix}Sale Price (${sale.toLocaleString()}) must be strictly greater than Wholesale Price (${ws.toLocaleString()}).`,
    };
  }

  return { valid: true };
}

/**
 * Computes the accurate map of currently SOLD IMEIs, properly excluding:
 * - Cancelled / Voided invoices (`sale.status === 'CANCELLED'`)
 * - Returned items/IMEIs tracked via `salesReturns` OR inline `sale.returnStatus` / `soldItem.returnedImeis`
 * - `imeiRecords` whose status has been restored to `'AVAILABLE'` / `'RETURNED'` (unless a newer un-returned sale exists)
 */
export function getActiveSoldImeiMap({
  imeiRecords = [],
  sales = [],
  salesReturns = [],
}: {
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
}): Map<string, { invoiceNo?: string; soldDate?: string }> {
  const normInv = (s?: string) => (s || '').trim().replace(/^#+/, '').toLowerCase();

  const cancelledInvSet = new Set<string>();
  for (const sale of sales) {
    if (sale.status === 'CANCELLED' && sale.invNo) {
      cancelledInvSet.add(normInv(sale.invNo));
    }
  }

  // Track returned IMEIs by specific original invoice AND latest unlinked return timestamp per IMEI
  const returnedInvImeiSet = new Set<string>();
  const latestUnlinkedReturnTimeByImei = new Map<string, number>();

  const parseTime = (iso?: string): number => {
    if (!iso) return 0;
    const ms = new Date(iso).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };

  const parseReturnTime = (returnDate?: string, updatedAt?: string): number => {
    const rMs = parseTime(returnDate);
    const uMs = parseTime(updatedAt);
    if (!rMs) return uMs;
    if (returnDate && !returnDate.includes('T') && uMs > 0) {
      const rDay = new Date(rMs).toISOString().slice(0, 10);
      const uDay = new Date(uMs).toISOString().slice(0, 10);
      if (rDay === uDay) return uMs;
    }
    return rMs;
  };

  for (const ret of salesReturns) {
    const retTime = parseReturnTime(ret.returnDate, ret.updatedAt);
    const origInvLower = normInv(ret.originalInvNo);
    for (const retItem of ret.items || []) {
      const retItemImeis = extractItemImeis(retItem);
      for (const im of retItemImeis) {
        const lower = im.toLowerCase();
        if (origInvLower) {
          returnedInvImeiSet.add(`${origInvLower}:::${lower}`);
        } else {
          const prevT = latestUnlinkedReturnTimeByImei.get(lower) ?? -1;
          if (retTime >= prevT) {
            latestUnlinkedReturnTimeByImei.set(lower, retTime);
          }
        }
      }
    }
  }

  // Scan active (non-cancelled) sales and keep only the latest UN-RETURNED sale per IMEI
  const latestActiveSaleByImei = new Map<
    string,
    { invoiceNo: string; normInvNo: string; soldDate?: string; time: number }
  >();

  for (const sale of sales) {
    if (sale.status === 'CANCELLED') continue;
    const saleTime = parseTime(sale.date);
    const invLower = normInv(sale.invNo);

    for (const soldItem of sale.items || []) {
      const itemRetImeis = new Set(
        (soldItem.returnedImeis || []).map(x => x.trim().toLowerCase()).filter(Boolean)
      );
      const isItemFullyReturned =
        sale.returnStatus === 'FULL' ||
        (Number(soldItem.returnedQty) || 0) >= Math.max(1, Number(soldItem.qty) || 1);

      const soldItemImeis = extractItemImeis(soldItem);
      for (const im of soldItemImeis) {
        const lower = im.toLowerCase();
        const returnedForThisInv = Boolean(invLower && returnedInvImeiSet.has(`${invLower}:::${lower}`));
        const unlinkedRetT = latestUnlinkedReturnTimeByImei.get(lower);
        const returnedInline = isItemFullyReturned || itemRetImeis.has(lower);
        const returnedLaterUnlinked =
          unlinkedRetT !== undefined && (invLower ? unlinkedRetT > saleTime : unlinkedRetT >= saleTime);

        if (returnedInline || returnedForThisInv || returnedLaterUnlinked) {
          continue;
        }

        const prev = latestActiveSaleByImei.get(lower);
        if (!prev || saleTime >= prev.time) {
          latestActiveSaleByImei.set(lower, {
            invoiceNo: sale.invNo,
            normInvNo: invLower,
            soldDate: sale.date,
            time: saleTime,
          });
        }
      }
    }
  }

  const soldImeis = new Map<string, { invoiceNo?: string; soldDate?: string }>();

  // First seed from latest un-returned active sales
  for (const [lower, info] of latestActiveSaleByImei.entries()) {
    soldImeis.set(lower, {
      invoiceNo: info.invoiceNo,
      soldDate: info.soldDate,
    });
  }

  // Reconcile against imeiRecords
  for (const rec of imeiRecords) {
    const lower = (rec.imei || '').trim().toLowerCase();
    if (!lower) continue;
    const recInvLower = normInv(rec.invoiceNo);
    const recTime = parseTime(rec.updatedAt || rec.soldDate);
    const activeSale = latestActiveSaleByImei.get(lower);

    if (rec.status === 'SOLD') {
      const wasCancelled = Boolean(recInvLower && cancelledInvSet.has(recInvLower));
      const wasReturnedForInv = Boolean(recInvLower && returnedInvImeiSet.has(`${recInvLower}:::${lower}`));
      const unlinkedRetT = latestUnlinkedReturnTimeByImei.get(lower);
      const wasReturnedUnlinked = unlinkedRetT !== undefined && unlinkedRetT >= recTime;

      if (wasCancelled || wasReturnedForInv || wasReturnedUnlinked) {
        if (activeSale && (!unlinkedRetT || activeSale.time > unlinkedRetT)) {
          soldImeis.set(lower, {
            invoiceNo: activeSale.invoiceNo,
            soldDate: activeSale.soldDate,
          });
        } else {
          soldImeis.delete(lower);
        }
      } else if (!soldImeis.has(lower)) {
        soldImeis.set(lower, {
          invoiceNo: rec.invoiceNo,
          soldDate: rec.soldDate,
        });
      }
    } else {
      // rec.status is AVAILABLE / RETURNED
      // Active un-returned sales in `sales` remain authoritative; a RETURNED record from an older invoice
      // (or a sync-updated timestamp) must never wipe out a newer un-returned sale.
      if (activeSale) {
        const sameInvoiceOrUnlinked = !recInvLower || recInvLower === activeSale.normInvNo;
        const soldTimeForRec = parseTime(rec.soldDate);
        const recReturnedSameSale =
          rec.status === 'RETURNED' &&
          sameInvoiceOrUnlinked &&
          (recInvLower === activeSale.normInvNo || (soldTimeForRec > 0 && soldTimeForRec >= activeSale.time));
        if (recReturnedSameSale) {
          soldImeis.delete(lower);
        } else {
          soldImeis.set(lower, {
            invoiceNo: activeSale.invoiceNo,
            soldDate: activeSale.soldDate,
          });
        }
      } else {
        soldImeis.delete(lower);
      }
    }
  }

  return soldImeis;
}

export function validateImeis({
  imeisToCheck,
  currentProductId,
  allowedExistingImeis = [],
  allowedSoldImeis = [],
  inventory = [],
  imeiRecords = [],
  sales = [],
  salesReturns = [],
}: {
  imeisToCheck: string[];
  currentProductId?: string;
  allowedExistingImeis?: string[];
  allowedSoldImeis?: string[];
  inventory?: InventoryItem[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
}): ImeiValidationResult {
  const cleanedList = imeisToCheck.map(i => (i || '').toString().trim()).filter(Boolean);
  if (cleanedList.length === 0) {
    return { valid: true };
  }

  const allowedSet = new Set(allowedExistingImeis.map(i => (i || '').toString().trim().toLowerCase()).filter(Boolean));
  const allowedSoldSet = new Set(allowedSoldImeis.map(i => (i || '').toString().trim().toLowerCase()).filter(Boolean));

  // 0. Enforce strictly 1 IMEI per entry box (no embedded delimiters or concatenated IMEIs)
  for (const imei of cleanedList) {
    if (/[\s,;|]/.test(imei) || imei.length > MAX_SINGLE_IMEI_LENGTH) {
      return {
        valid: false,
        error: `Each box can only hold 1 IMEI (invalid/multiple IMEI detected: "${imei.slice(0, 20)}...").`,
        duplicateImei: imei,
      };
    }
  }

  // 1. Check for duplicates within the entered input list
  const seenInInput = new Set<string>();
  for (const imei of cleanedList) {
    const lower = imei.toLowerCase();
    if (seenInInput.has(lower)) {
      return {
        valid: false,
        error: `This IMEI already exists in inventory. (Duplicate in current entry: ${imei})`,
        duplicateImei: imei,
      };
    }
    seenInInput.add(lower);
  }

  // 2. Build set of currently available inventory IMEIs (excluding currentProductId if editing)
  const availableInventoryImeis = new Map<string, { productId: string; productName: string }>();
  for (const item of inventory) {
    if (currentProductId && item.id === currentProductId) {
      continue;
    }
    // Only check active inventory items
    if (item.status === 'ARCHIVED') {
      continue;
    }
    const itemImeis = extractItemImeis(item);
    for (const imei of itemImeis) {
      const lowerImei = imei.toLowerCase();
      if (allowedSet.has(lowerImei)) {
        continue;
      }
      availableInventoryImeis.set(lowerImei, {
        productId: item.id,
        productName: item.name,
      });
    }
  }

  // 3. Build accurate map of currently SOLD IMEIs (reconciled with cancellations & sales returns)
  const soldImeis = getActiveSoldImeiMap({ imeiRecords, sales, salesReturns });

  // 4. Validate each entered IMEI against Available Stock & Active Sold History
  for (const imei of cleanedList) {
    const lower = imei.toLowerCase();

    // Check if exists in other available inventory
    if (availableInventoryImeis.has(lower)) {
      const existing = availableInventoryImeis.get(lower)!;
      return {
        valid: false,
        error: `This IMEI already exists in inventory (Product: "${existing.productName}").`,
        duplicateImei: imei,
      };
    }

    // Check if was currently sold (excluding cancelled/returned invoices and current item's existing IMEIs)
    if (soldImeis.has(lower) && !allowedSoldSet.has(lower)) {
      const soldInfo = soldImeis.get(lower);
      return {
        valid: false,
        error: `This IMEI has already been sold${soldInfo?.invoiceNo ? ` on Invoice #${soldInfo.invoiceNo}` : ''}.`,
        duplicateImei: imei,
      };
    }
  }

  return { valid: true };
}

const DEVICE_TAG_STORAGE_KEY = 'MOBILE_POS_DEVICE_TAG';

function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
    return true;
  }
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return true;
  }
  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 1024 && 'ontouchstart' in window) {
    return true;
  }
  return false;
}

export function getDeviceShortTag(): string {
  const isMobile = isLikelyMobileDevice();
  const prefixChar = isMobile ? 'M' : 'D';
  try {
    const existing = localStorage.getItem(DEVICE_TAG_STORAGE_KEY);
    if (existing && /^[A-Z0-9]{3,5}$/.test(existing)) {
      return existing;
    }
  } catch {
    // ignore storage read errors
  }

  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 2; i++) {
    rand += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  const tag = `${prefixChar}${rand}`;
  try {
    localStorage.setItem(DEVICE_TAG_STORAGE_KEY, tag);
  } catch {
    // ignore storage write errors
  }
  return tag;
}

/**
 * Persistent Unique Sequence Invoice Number Generator
 *
 * Format: INV-YYYYMMDD-0001 (or INV-YYYYMMDD-0001-M4K on mobile/offline devices)
 * Prevents cross-device invoice ID collisions when offline or on flaky mobile networks.
 */
export function generateNextInvoiceNumber(
  existingSales: SaleRecord[] = [],
  date: Date = new Date()
): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const dateStr = `${year}${month}${day}`;
  const prefix = `INV-${dateStr}-`;

  let maxSeq = 0;
  const existingInvSet = new Set<string>();

  for (const sale of existingSales) {
    if (!sale.invNo) continue;
    existingInvSet.add(sale.invNo);

    if (sale.invNo.startsWith(prefix)) {
      const seqPart = sale.invNo.substring(prefix.length);
      const parsed = parseInt(seqPart.split('-')[0], 10);
      if (!isNaN(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    } else if (sale.invNo.startsWith('INV-')) {
      // Check if same date in ISO string
      const saleDate = new Date(sale.date);
      if (
        saleDate.getFullYear() === year &&
        saleDate.getMonth() === date.getMonth() &&
        saleDate.getDate() === date.getDate()
      ) {
        const parts = sale.invNo.split('-');
        const numericPart = parts.slice(2).find(p => /^\d+$/.test(p));
        if (numericPart) {
          const num = parseInt(numericPart, 10);
          if (!isNaN(num) && num > maxSeq) {
            maxSeq = num;
          }
        }
      }
    }
  }

  // Always attach a persistent per-device short tag so two devices never generate the same invoice ID
  const suffix = `-${getDeviceShortTag()}`;

  let nextSeq = maxSeq + 1;
  let candidate = `${prefix}${String(nextSeq).padStart(4, '0')}${suffix}`;
  while (existingInvSet.has(candidate)) {
    nextSeq++;
    candidate = `${prefix}${String(nextSeq).padStart(4, '0')}${suffix}`;
  }
  return candidate;
}

/**
 * Updates IMEI ledger when a sale is completed.
 * Marks sold IMEIs as SOLD, links to invoice, sale date, and customer.
 * Preserves all historical IMEI information permanently.
 */
export function recordImeisSold({
  sale,
  existingImeiRecords = [],
  inventory = [],
}: {
  sale: SaleRecord;
  existingImeiRecords?: ImeiRecord[];
  inventory?: InventoryItem[];
}): ImeiRecord[] {
  const updatedRecords = [...existingImeiRecords];
  const now = new Date().toISOString();

  for (const soldItem of sale.items) {
    const soldImeis = extractItemImeis(soldItem);

    for (const imei of soldImeis) {
      const existingIdx = updatedRecords.findIndex(
        r => r.imei.toLowerCase() === imei.toLowerCase()
      );

      if (existingIdx >= 0) {
        const cur = updatedRecords[existingIdx];
        const nextSoldDate = sale.date || cur.soldDate || now;
        const alreadyMatches =
          cur.status === 'SOLD' &&
          (cur.invoiceNo || '') === (sale.invNo || '') &&
          (cur.soldDate || '') === nextSoldDate &&
          (cur.customerName || '') === (sale.custName || '') &&
          (cur.customerPhone || '') === (sale.custPhone || '');
        if (!alreadyMatches) {
          updatedRecords[existingIdx] = {
            ...cur,
            status: 'SOLD',
            invoiceNo: sale.invNo,
            soldDate: nextSoldDate,
            customerName: sale.custName,
            customerPhone: sale.custPhone,
            updatedAt: now,
          };
        }
      } else {
        const matchedInv = inventory.find(i => i.id === soldItem.id);
        updatedRecords.push({
          id: 'IMEI-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
          imei,
          productId: soldItem.id,
          productName: soldItem.name,
          category: soldItem.category || matchedInv?.category,
          status: 'SOLD',
          invoiceNo: sale.invNo,
          soldDate: sale.date || now,
          customerName: sale.custName,
          customerPhone: sale.custPhone,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  return updatedRecords;
}

/**
 * Registers new available IMEIs into the IMEI tracking ledger when stock is added or purchased.
 */
export function recordImeisAvailable({
  items,
  existingImeiRecords = [],
  purchaseBillNo,
  purchaseParty,
}: {
  items: { id: string; name: string; category?: string; imei?: string; imeis?: string[] }[];
  existingImeiRecords?: ImeiRecord[];
  purchaseBillNo?: string;
  purchaseParty?: string;
}): ImeiRecord[] {
  const updatedRecords = [...existingImeiRecords];
  const now = new Date().toISOString();

  for (const item of items) {
    const imeis = extractItemImeis(item);
    for (const imei of imeis) {
      const existingIdx = updatedRecords.findIndex(
        r => r.imei.toLowerCase() === imei.toLowerCase()
      );

      if (existingIdx >= 0) {
        // If it was previously returned or available, update product link ONLY when fields actually changed
        const cur = updatedRecords[existingIdx];
        if (cur.status !== 'SOLD') {
          const nextCat = item.category || cur.category;
          const nextBill = purchaseBillNo || cur.purchaseBillNo;
          const nextParty = purchaseParty || cur.purchaseParty;
          const alreadyMatches =
            cur.status === 'AVAILABLE' &&
            cur.productId === item.id &&
            cur.productName === item.name &&
            (cur.category || '') === (nextCat || '') &&
            (cur.purchaseBillNo || '') === (nextBill || '') &&
            (cur.purchaseParty || '') === (nextParty || '');
          if (!alreadyMatches) {
            updatedRecords[existingIdx] = {
              ...cur,
              productId: item.id,
              productName: item.name,
              category: nextCat,
              status: 'AVAILABLE',
              purchaseBillNo: nextBill,
              purchaseParty: nextParty,
              updatedAt: now,
            };
          }
        }
      } else {
        updatedRecords.push({
          id: 'IMEI-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
          imei,
          productId: item.id,
          productName: item.name,
          category: item.category,
          status: 'AVAILABLE',
          purchaseBillNo,
          purchaseParty,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  return updatedRecords;
}

/**
 * Generates unique sequence number for Sales Returns: RET-YYYYMMDD-0001, RET-YYYYMMDD-0002...
 */
export function generateNextReturnNumber(
  existingReturns: { returnNo?: string; returnDate?: string }[] = [],
  date: Date = new Date()
): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const dateStr = `${year}${month}${day}`;
  const prefix = `RET-${dateStr}-`;

  let maxSeq = 0;
  for (const ret of existingReturns) {
    if (ret.returnNo && ret.returnNo.startsWith(prefix)) {
      const seqPart = ret.returnNo.substring(prefix.length);
      const parsed = parseInt(seqPart, 10);
      if (!isNaN(parsed) && parsed > maxSeq) {
        maxSeq = parsed;
      }
    }
  }

  const nextSeq = maxSeq + 1;
  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

/**
 * Updates IMEI ledger when an IMEI product is returned.
 * Restores the IMEI status to AVAILABLE so it can be re-sold.
 */
export function recordImeisReturned({
  returnedImeis,
  productId,
  productName,
  existingImeiRecords = [],
}: {
  returnedImeis: string[];
  productId: string;
  productName: string;
  existingImeiRecords?: ImeiRecord[];
}): ImeiRecord[] {
  const updatedRecords = [...existingImeiRecords];
  const now = new Date().toISOString();

  for (const imei of returnedImeis) {
    const clean = (imei || '').trim();
    if (!clean) continue;

    const existingIdx = updatedRecords.findIndex(
      r => r.imei.toLowerCase() === clean.toLowerCase()
    );

    if (existingIdx >= 0) {
      const cur = updatedRecords[existingIdx];
      if (
        cur.status !== 'AVAILABLE' ||
        cur.productId !== productId ||
        cur.productName !== productName
      ) {
        updatedRecords[existingIdx] = {
          ...cur,
          status: 'AVAILABLE',
          productId,
          productName,
          updatedAt: now,
        };
      }
    } else {
      updatedRecords.push({
        id: 'IMEI-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
        imei: clean,
        productId,
        productName,
        status: 'AVAILABLE',
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  return updatedRecords;
}

/**
 * Removes any actively SOLD IMEIs that are still lingering inside `inventory` items/variants,
 * repairs mismatched item/variant `qty` when sold IMEIs were already stripped but `qty` stayed inflated,
 * and ensures their `imeiRecords` are marked SOLD.
 * Only mutates items/records that actually need repair so Firestore writes remain minimal.
 */
export function repairSoldImeiConsistency({
  inventory = [],
  imeiRecords = [],
  sales = [],
  salesReturns = [],
  supplierPurchases = [],
  now = new Date().toISOString(),
}: {
  inventory?: InventoryItem[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  salesReturns?: SalesReturnRecord[];
  supplierPurchases?: SupplierPurchase[];
  now?: string;
}): {
  inventory: InventoryItem[];
  imeiRecords: ImeiRecord[];
  changedItems: InventoryItem[];
  cleanedImeisCount: number;
  cleanedQtyCount: number;
  activeSoldMap: Map<string, { invoiceNo?: string; soldDate?: string }>;
} {
  const activeSoldMap = getActiveSoldImeiMap({ imeiRecords, sales, salesReturns });
  const normNameCat = (name?: string, cat?: string) =>
    `${(name || '').trim().toLowerCase().replace(/\s+/g, ' ')}:::${(cat || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
  const normOnlyName = (name?: string) =>
    (name || '').trim().toLowerCase().replace(/\s+/g, ' ');

  const splitTokens = (val?: string | string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const arr = Array.isArray(val) ? val : val ? [val] : [];
    for (const entry of arr) {
      for (const part of String(entry || '').split(/[,;\r\n]+/)) {
        const clean = part.trim();
        if (!clean) continue;
        const low = clean.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          out.push(clean);
        }
      }
    }
    return out;
  };

  // Build active sold IMEI sets & net sold quantities per productId / productName
  const soldImeisByProductId = new Map<string, Set<string>>();
  const soldImeisByName = new Map<string, Set<string>>();
  const netSoldQtyByProductId = new Map<string, number>();
  const netSoldQtyByName = new Map<string, number>();

  const addSoldImeiLink = (map: Map<string, Set<string>>, key: string, lowImei: string) => {
    if (!key || !lowImei) return;
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    set.add(lowImei);
  };

  for (const rec of imeiRecords) {
    const low = (rec.imei || '').trim().toLowerCase();
    if (!low || !activeSoldMap.has(low)) continue;
    if (rec.productId) addSoldImeiLink(soldImeisByProductId, rec.productId, low);
    if (rec.productName) addSoldImeiLink(soldImeisByName, normOnlyName(rec.productName), low);
  }

  for (const sale of sales) {
    if (sale.status === 'CANCELLED') continue;
    for (const si of sale.items || []) {
      const siImeis = extractItemImeis(si);
      const siReturnedSet = new Set(
        (si.returnedImeis || []).map(x => x.trim().toLowerCase()).filter(Boolean)
      );
      const isFullRet =
        sale.returnStatus === 'FULL' ||
        (Number(si.returnedQty) || 0) >= Math.max(1, Number(si.qty) || 1);
      const netQty = isFullRet
        ? 0
        : Math.max(0, (Number(si.qty) || 0) - (Number(si.returnedQty) || 0));

      if (si.id && netQty > 0) {
        netSoldQtyByProductId.set(si.id, (netSoldQtyByProductId.get(si.id) || 0) + netQty);
      }
      const nKey = normOnlyName(si.name);
      if (nKey && netQty > 0) {
        netSoldQtyByName.set(nKey, (netSoldQtyByName.get(nKey) || 0) + netQty);
      }

      for (const im of siImeis) {
        const low = im.toLowerCase();
        if (siReturnedSet.has(low) || !activeSoldMap.has(low)) continue;
        if (si.id) addSoldImeiLink(soldImeisByProductId, si.id, low);
        if (nKey) addSoldImeiLink(soldImeisByName, nKey, low);
      }
    }
  }

  // Subtract standalone salesReturns from netSoldQty maps when not already reflected in returnedQty
  for (const ret of salesReturns) {
    const origSale = sales.find(
      s => s.invNo && ret.originalInvNo && s.invNo.toLowerCase() === ret.originalInvNo.toLowerCase()
    );
    if (origSale?.returnStatus === 'FULL') continue;
    for (const ri of ret.items || []) {
      const pid = ri.productId || ri.itemId;
      const rQty = Math.max(0, Number(ri.qty) || 0);
      if (rQty <= 0) continue;
      if (pid && !origSale?.items.some(si => si.id === pid && (Number(si.returnedQty) || 0) > 0)) {
        netSoldQtyByProductId.set(pid, Math.max(0, (netSoldQtyByProductId.get(pid) || 0) - rQty));
      }
      const nKey = normOnlyName(ri.name);
      if (nKey && !origSale?.items.some(si => normOnlyName(si.name) === nKey && (Number(si.returnedQty) || 0) > 0)) {
        netSoldQtyByName.set(nKey, Math.max(0, (netSoldQtyByName.get(nKey) || 0) - rQty));
      }
    }
  }

  // Track Stock Inward totals per product (name + category) to verify 100%-IMEI-tracked inward stock
  const inwardByNameCat = new Map<string, { qty: number; imeis: Set<string> }>();
  for (const p of supplierPurchases) {
    if (!p || p.status === 'REVERSED') continue;
    for (const pi of p.items || []) {
      if (isUsedCategory(pi.category)) continue;
      const key = normNameCat(pi.name, pi.category);
      const entry = inwardByNameCat.get(key) || { qty: 0, imeis: new Set<string>() };
      entry.qty += Math.max(0, Number(pi.qty) || 0);
      extractItemImeis(pi).forEach(im => entry.imeis.add(im.toLowerCase()));
      inwardByNameCat.set(key, entry);
    }
  }

  // 1. Repair stale imeiRecords that are actively sold in `sales` but still marked AVAILABLE/RETURNED
  const nextImeiRecords = imeiRecords.map(rec => {
    const low = (rec.imei || '').trim().toLowerCase();
    if (!low) return rec;
    const soldInfo = activeSoldMap.get(low);
    if (soldInfo && rec.status !== 'SOLD') {
      return {
        ...rec,
        status: 'SOLD' as const,
        invoiceNo: rec.invoiceNo || soldInfo.invoiceNo,
        soldDate: rec.soldDate || soldInfo.soldDate || now,
        updatedAt: now,
      };
    }
    return rec;
  });

  // 2. Strip any sold IMEIs sitting inside inventory items/variants AND heal inflated qty mismatches
  const changedItems: InventoryItem[] = [];
  let cleanedImeisCount = 0;
  let cleanedQtyCount = 0;

  const nextInventory = inventory.map(item => {
    const allItemImeis = extractItemImeis(item);
    const soldFoundInItem = new Set<string>();
    for (const im of allItemImeis) {
      const low = im.toLowerCase();
      if (activeSoldMap.has(low)) {
        soldFoundInItem.add(low);
      }
    }

    const curQty = Math.max(0, Number(item.qty) || 0);
    const beforeVariants = Array.isArray(item.variants) ? item.variants : [];
    const beforeVariantQtySum = beforeVariants.reduce((sum, v) => sum + Math.max(0, Number(v.qty) || 0), 0);
    const hadVariantSumMatchingItem = beforeVariants.length > 0 && beforeVariantQtySum === curQty;

    // Gather all active sold IMEIs linked to this product
    const soldForProduct = new Set<string>(soldFoundInItem);
    const byId = soldImeisByProductId.get(item.id);
    if (byId) byId.forEach(im => soldForProduct.add(im));
    const nName = normOnlyName(item.name);
    if (!isUsedCategory(item.category) && nName) {
      const byName = soldImeisByName.get(nName);
      if (byName) byName.forEach(im => soldForProduct.add(im));
    }

    // Check if inward purchases for this product tracked 100% of units via IMEI
    const inwardInfo = !isUsedCategory(item.category)
      ? inwardByNameCat.get(normNameCat(item.name, item.category))
      : undefined;
    const netSoldCountForName = Math.max(
      netSoldQtyByProductId.get(item.id) || 0,
      !isUsedCategory(item.category) ? netSoldQtyByName.get(nName) || 0 : 0
    );

    // Strip any sold IMEIs from variants
    let cleanedVariants: InventoryItem['variants'] = item.variants;
    let variantMutated = false;
    if (beforeVariants.length > 0) {
      const nextVars = beforeVariants
        .map(v => {
          const vImeis = splitTokens(v.imeis);
          const remainingVImeis = vImeis.filter(im => !activeSoldMap.has(im.toLowerCase()));
          const removedFromV = vImeis.length - remainingVImeis.length;
          const curVQty = v.qty === '' || v.qty === undefined ? vImeis.length : Math.max(0, Number(v.qty) || 0);
          let nextVQty =
            removedFromV > 0
              ? Math.max(remainingVImeis.length, curVQty - removedFromV)
              : curVQty;
          if (removedFromV > 0 || nextVQty !== curVQty) {
            variantMutated = true;
          }
          return {
            ...v,
            qty: nextVQty,
            imeis: remainingVImeis,
          };
        })
        .filter(v => (Number(v.qty) || 0) > 0 || (Array.isArray(v.imeis) && v.imeis.length > 0));

      if (nextVars.length !== beforeVariants.length) {
        variantMutated = true;
      }
      cleanedVariants = nextVars.length > 0 ? nextVars : undefined;
    }

    const topImeisRaw = splitTokens([...(item.imeis || []), ...(item.imei ? [item.imei] : [])]);
    const remainingTopImeis = topImeisRaw.filter(im => !activeSoldMap.has(im.toLowerCase()));
    const variantRemainingSet = new Set<string>();
    const remainingFromVariants: string[] = [];
    for (const v of cleanedVariants || []) {
      for (const im of v.imeis || []) {
        const low = im.toLowerCase();
        if (!variantRemainingSet.has(low)) {
          variantRemainingSet.add(low);
          remainingFromVariants.push(im);
        }
      }
    }
    const finalRemainingImeis: string[] = [];
    const seenFinal = new Set<string>();
    for (const im of [...remainingTopImeis, ...remainingFromVariants]) {
      const low = im.toLowerCase();
      if (!seenFinal.has(low) && !activeSoldMap.has(low)) {
        seenFinal.add(low);
        finalRemainingImeis.push(im);
      }
    }

    const afterVariantQtySum = (cleanedVariants || []).reduce((sum, v) => sum + Math.max(0, Number(v.qty) || 0), 0);
    let nextQty = hadVariantSumMatchingItem
      ? afterVariantQtySum
      : Math.max(finalRemainingImeis.length, curQty - soldFoundInItem.size);

    // Heal inflated qty when sold IMEIs were already stripped in past sales/edits (e.g. 5 IMEIs left, qty stuck at 15)
    const remainingCount = finalRemainingImeis.length;
    const allInwardFullImeis = Boolean(
      inwardInfo &&
        inwardInfo.qty > 0 &&
        inwardInfo.imeis.size >= inwardInfo.qty &&
        netSoldCountForName > 0 &&
        Math.max(0, inwardInfo.qty - netSoldCountForName) === remainingCount
    );
    const soldAccountsForExtraQty =
      nextQty > remainingCount &&
      soldForProduct.size > 0 &&
      (remainingCount > 0 || allInwardFullImeis) &&
      (remainingCount + soldForProduct.size >= nextQty || allInwardFullImeis);

    if (soldAccountsForExtraQty) {
      nextQty = remainingCount;
      if (cleanedVariants && cleanedVariants.length === 1) {
        if ((Number(cleanedVariants[0].qty) || 0) !== remainingCount) {
          cleanedVariants = [{ ...cleanedVariants[0], qty: remainingCount }];
          variantMutated = true;
        }
      } else if (cleanedVariants && cleanedVariants.length > 1) {
        const sumVImeis = cleanedVariants.reduce((s, v) => s + (v.imeis?.filter(Boolean).length || 0), 0);
        if (sumVImeis === remainingCount) {
          cleanedVariants = cleanedVariants
            .map(v => {
              const vImLen = v.imeis?.filter(Boolean).length || 0;
              const vQ = Number(v.qty) || 0;
              if (vQ !== vImLen) variantMutated = true;
              return { ...v, qty: vImLen };
            })
            .filter(v => (Number(v.qty) || 0) > 0 || (Array.isArray(v.imeis) && v.imeis.length > 0));
          if (cleanedVariants.length === 0) cleanedVariants = undefined;
        }
      }
    } else if (cleanedVariants && cleanedVariants.length === 1 && (Number(cleanedVariants[0].qty) || 0) !== nextQty) {
      // Keep single variant qty synchronized with item qty when it drifted
      const singleV = cleanedVariants[0];
      const vImLen = singleV.imeis?.filter(Boolean).length || 0;
      if ((Number(singleV.qty) || 0) > nextQty && nextQty >= vImLen) {
        cleanedVariants = [{ ...singleV, qty: nextQty }];
        variantMutated = true;
      } else if (nextQty > (Number(singleV.qty) || 0) && (Number(singleV.qty) || 0) === vImLen && soldForProduct.size > 0 && vImLen === remainingCount) {
        nextQty = vImLen;
      }
    }

    const hasAnyMutation =
      soldFoundInItem.size > 0 ||
      nextQty !== curQty ||
      variantMutated;

    if (!hasAnyMutation) return item;

    cleanedImeisCount += soldFoundInItem.size;
    if (curQty > nextQty) {
      cleanedQtyCount += curQty - nextQty;
    }

    const cleanedItem: InventoryItem = {
      ...item,
      qty: nextQty,
      imeis: finalRemainingImeis.length > 0 ? finalRemainingImeis : undefined,
      imei: finalRemainingImeis.length > 0 ? finalRemainingImeis.join(', ') : undefined,
      variants: cleanedVariants,
      updatedAt: now,
    };
    changedItems.push(cleanedItem);
    return cleanedItem;
  });

  return {
    inventory: nextInventory,
    imeiRecords: nextImeiRecords,
    changedItems,
    cleanedImeisCount,
    cleanedQtyCount,
    activeSoldMap,
  };
}

/**
 * Plays a distinct warning double-beep and triggers device vibration when an invalid/unknown IMEI is scanned.
 */
export function playErrorAlertFeedback(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(420, ctx.currentTime);
      osc.frequency.setValueAtTime(290, ctx.currentTime + 0.11);
      gain.gain.setValueAtTime(0.22, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.26);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
      setTimeout(() => {
        ctx.close().catch(() => {});
      }, 340);
    }
  } catch {
    // Ignore audio restrictions
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([120, 60, 120]);
    }
  } catch {
    // Ignore vibration errors
  }
}

export interface SoftwareCodeLookupResult {
  exists: boolean;
  inActiveStock: boolean;
  isSold: boolean;
  matchSource?: 'inventory' | 'imeiRecords' | 'sales' | 'purchases';
  matchedName?: string;
  invoiceNo?: string;
}

/**
 * Checks whether a scanned IMEI / barcode / invoice code exists anywhere in the software records.
 */
export function lookupCodeInSoftwareRecords({
  code,
  inventory = [],
  imeiRecords = [],
  sales = [],
  supplierPurchases = [],
  salesReturns = [],
}: {
  code: string;
  inventory?: InventoryItem[];
  imeiRecords?: ImeiRecord[];
  sales?: SaleRecord[];
  supplierPurchases?: SupplierPurchase[];
  salesReturns?: SalesReturnRecord[];
}): SoftwareCodeLookupResult {
  const clean = (code || '').trim().toLowerCase();
  const cleanAlnum = clean.replace(/[^0-9a-zA-Z]/g, '');
  if (!clean) {
    return { exists: false, inActiveStock: false, isSold: false };
  }

  const matchesToken = (candidate?: string): boolean => {
    if (!candidate) return false;
    const cLow = candidate.trim().toLowerCase();
    if (!cLow) return false;
    if (cLow === clean) return true;
    const cAlnum = cLow.replace(/[^0-9a-zA-Z]/g, '');
    return Boolean(cleanAlnum && cAlnum && cAlnum === cleanAlnum);
  };

  const activeSoldMap = getActiveSoldImeiMap({ imeiRecords, sales, salesReturns });
  const soldEntry = activeSoldMap.get(clean) || (cleanAlnum ? activeSoldMap.get(cleanAlnum) : undefined);

  // 1. Active & Archived inventory (IMEIs or barcode)
  let inactiveInventoryMatch: SoftwareCodeLookupResult | null = null;
  for (const item of inventory) {
    const itemImeis = extractItemImeis(item);
    if (itemImeis.some(im => matchesToken(im))) {
      const inStock = item.status !== 'ARCHIVED' && (Number(item.qty) || 0) > 0;
      if (inStock) {
        return {
          exists: true,
          inActiveStock: true,
          isSold: false,
          matchSource: 'inventory',
          matchedName: item.name,
        };
      }
      if (!inactiveInventoryMatch) {
        inactiveInventoryMatch = {
          exists: true,
          inActiveStock: false,
          isSold: Boolean(soldEntry),
          matchSource: 'inventory',
          matchedName: item.name,
          invoiceNo: soldEntry?.invoiceNo,
        };
      }
    }
    if (matchesToken(item.barcode)) {
      return {
        exists: true,
        inActiveStock: item.status !== 'ARCHIVED',
        isSold: false,
        matchSource: 'inventory',
        matchedName: item.name,
      };
    }
  }

  // 2. Active sales & sold IMEI map (prefer non-cancelled active sale matching sold IMEI)
  for (const sale of sales) {
    if (sale.status === 'CANCELLED') continue;
    if (matchesToken(sale.invNo) || matchesToken(`#${sale.invNo}`)) {
      return {
        exists: true,
        inActiveStock: false,
        isSold: true,
        matchSource: 'sales',
        matchedName: sale.custName,
        invoiceNo: sale.invNo,
      };
    }
    for (const si of sale.items || []) {
      if (extractItemImeis(si).some(im => matchesToken(im)) || matchesToken(si.barcode)) {
        return {
          exists: true,
          inActiveStock: false,
          isSold: Boolean(soldEntry) || true,
          matchSource: 'sales',
          matchedName: si.name,
          invoiceNo: soldEntry?.invoiceNo || sale.invNo,
        };
      }
    }
  }

  // 3. IMEI Records
  for (const rec of imeiRecords) {
    if (matchesToken(rec.imei)) {
      return {
        exists: true,
        inActiveStock: rec.status === 'AVAILABLE',
        isSold: Boolean(soldEntry) || rec.status === 'SOLD',
        matchSource: 'imeiRecords',
        matchedName: rec.productName,
        invoiceNo: soldEntry?.invoiceNo || rec.invoiceNo,
      };
    }
  }

  if (inactiveInventoryMatch) {
    return inactiveInventoryMatch;
  }

  // Fallback: check cancelled sales only if no active stock/sale/imeiRecord matched
  for (const sale of sales) {
    if (sale.status !== 'CANCELLED') continue;
    if (matchesToken(sale.invNo) || matchesToken(`#${sale.invNo}`)) {
      return {
        exists: true,
        inActiveStock: false,
        isSold: false,
        matchSource: 'sales',
        matchedName: sale.custName,
        invoiceNo: sale.invNo,
      };
    }
    for (const si of sale.items || []) {
      if (extractItemImeis(si).some(im => matchesToken(im)) || matchesToken(si.barcode)) {
        return {
          exists: true,
          inActiveStock: false,
          isSold: Boolean(soldEntry),
          matchSource: 'sales',
          matchedName: si.name,
          invoiceNo: soldEntry?.invoiceNo || sale.invNo,
        };
      }
    }
  }

  // 4. Supplier Purchases (Stock Inward)
  for (const p of supplierPurchases) {
    if (matchesToken(p.billNo)) {
      return {
        exists: true,
        inActiveStock: false,
        isSold: false,
        matchSource: 'purchases',
        matchedName: p.partyName,
      };
    }
    for (const pi of p.items || []) {
      if (extractItemImeis(pi).some(im => matchesToken(im)) || matchesToken(pi.barcode)) {
        return {
          exists: true,
          inActiveStock: false,
          isSold: Boolean(soldEntry),
          matchSource: 'purchases',
          matchedName: pi.name,
          invoiceNo: soldEntry?.invoiceNo,
        };
      }
    }
  }

  return { exists: false, inActiveStock: false, isSold: false };
}

/**
 * Removes or unregisters IMEIs when a purchase is cancelled / reversed.
 */
export function recordImeisReversed({
  purchaseBillNo,
  reversedImeis,
  existingImeiRecords = [],
  preserveSoldRecords = false,
  activeSoldImeiSet,
  onlyRemoveReversedImeis = false,
}: {
  purchaseBillNo: string;
  reversedImeis: string[];
  existingImeiRecords?: ImeiRecord[];
  preserveSoldRecords?: boolean;
  activeSoldImeiSet?: Set<string>;
  onlyRemoveReversedImeis?: boolean;
}): ImeiRecord[] {
  const cleanReversed = new Set(reversedImeis.map(i => i.toLowerCase().trim()).filter(Boolean));
  return existingImeiRecords.filter(rec => {
    const low = (rec.imei || '').trim().toLowerCase();
    if (preserveSoldRecords && (rec.status === 'SOLD' || (low && activeSoldImeiSet?.has(low)))) {
      return true;
    }
    if (cleanReversed.has(low)) {
      return false;
    }
    if (!onlyRemoveReversedImeis && rec.purchaseBillNo === purchaseBillNo && rec.status === 'AVAILABLE') {
      return false;
    }
    return true;
  });
}

/**
 * Returns ONLY the IMEI records that are newly created or modified compared to prevRecords.
 * Prevents rewriting hundreds/thousands of untouched historical IMEI docs on every transaction.
 */
export function diffChangedImeiRecords(
  prevRecords: ImeiRecord[] = [],
  nextRecords: ImeiRecord[] = []
): ImeiRecord[] {
  const prevByKey = new Map<string, ImeiRecord>();
  for (const r of prevRecords) {
    const key = r.id || r.imei.toLowerCase();
    prevByKey.set(key, r);
  }

  const changed: ImeiRecord[] = [];
  for (const next of nextRecords) {
    const key = next.id || next.imei.toLowerCase();
    const prev = prevByKey.get(key);
    if (!prev) {
      changed.push(next);
      continue;
    }
    if (
      (prev.imei || '').trim().toLowerCase() !== (next.imei || '').trim().toLowerCase() ||
      prev.status !== next.status ||
      (prev.invoiceNo || '') !== (next.invoiceNo || '') ||
      (prev.soldDate || '') !== (next.soldDate || '') ||
      (prev.customerName || '') !== (next.customerName || '') ||
      (prev.customerPhone || '') !== (next.customerPhone || '') ||
      (prev.purchaseBillNo || '') !== (next.purchaseBillNo || '') ||
      (prev.purchaseParty || '') !== (next.purchaseParty || '') ||
      prev.productId !== next.productId ||
      prev.productName !== next.productName ||
      (prev.category || '') !== (next.category || '')
    ) {
      changed.push(next);
    }
  }
  return changed;
}

