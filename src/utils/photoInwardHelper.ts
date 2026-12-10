import { InventoryItem, ImeiRecord, KhataCustomer, SaleRecord, SalesReturnRecord, SupplierPurchase } from '../types';
import { SavedPhoneContact, buildMergedContactDirectory } from './phoneContacts';
import { isUsedCategory, validateImeis } from './imeiManager';

export const INWARD_BRAND_PREFIXES = [
  'TECNO',
  'VIVO',
  'OPPO',
  'INFINIX',
  'REDMI',
  'XIAOMI',
  'REALME',
  'SAMSUNG',
  'ITEL',
  'HONOR',
  'HUAWEI',
  'NOKIA',
  'MOTOROLA',
  'MOTO',
  'ONEPLUS',
  'ONE PLUS',
  'POCO',
  'NOTHING',
  'ZTE',
  'APPLE',
  'GOOGLE',
  'LENOVO',
  'QMOBILE',
  'Q MOBILE',
  'SPARX',
  'VGOTEL',
  'SEGO',
  'DANY',
  'CALME',
  'GFIVE',
  "G'FIVE",
];

/**
 * Strips leading company/brand names (Tecno, Vivo, Oppo, Infinix, Redmi, etc.)
 * and formats the remaining model name strictly in ALL CAPITAL LETTERS.
 */
export function formatModelNameNoBrandUpper(rawModel: string, brandHint?: string): string {
  let clean = (rawModel || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!clean) return '';

  const hintUpper = (brandHint || '').replace(/\s+/g, ' ').trim().toUpperCase();
  const candidates = Array.from(
    new Set([hintUpper, ...INWARD_BRAND_PREFIXES].filter(Boolean))
  ).sort((a, b) => b.length - a.length);

  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    for (const brand of candidates) {
      if (clean === brand) continue;
      if (clean.startsWith(`${brand} `)) {
        const rest = clean.slice(brand.length).trim();
        if (rest) {
          clean = rest;
          stripped = true;
          break;
        }
      }
      if (clean.startsWith(`${brand}-`)) {
        const rest = clean.slice(brand.length + 1).trim();
        if (rest) {
          clean = rest;
          stripped = true;
          break;
        }
      }
    }
    if (!stripped) break;
  }

  return clean.replace(/\s+/g, ' ').trim();
}

export function formatColorUpper(rawColor?: string): string {
  return (rawColor || '').replace(/\s+/g, ' ').trim().toUpperCase();
}

const normCompareKey = (val?: string): string =>
  (val || '')
    .toUpperCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Matches a formatted model name (brand stripped, ALL CAPS) against active non-used inventory items.
 */
export function findMatchingInventoryProduct(
  formattedModelName: string,
  brand: string,
  inventory: InventoryItem[]
): { exact?: InventoryItem; suggestions: InventoryItem[] } {
  const nonUsedActive = inventory.filter(inv => inv.status !== 'ARCHIVED' && !isUsedCategory(inv.category));
  const targetStripped = normCompareKey(formatModelNameNoBrandUpper(formattedModelName, brand));
  const targetRaw = normCompareKey(formattedModelName);
  const targetTight = targetStripped.replace(/\s+/g, '');

  if (!targetStripped && !targetRaw) {
    return { exact: undefined, suggestions: [] };
  }

  let exact: InventoryItem | undefined;
  const scored: Array<{ item: InventoryItem; score: number }> = [];

  for (const inv of nonUsedActive) {
    const invRawKey = normCompareKey(inv.name);
    const invStrippedKey = normCompareKey(formatModelNameNoBrandUpper(inv.name));
    const invStrippedTight = invStrippedKey.replace(/\s+/g, '');

    if (
      (targetStripped && invStrippedKey === targetStripped) ||
      (targetRaw && invRawKey === targetRaw) ||
      (targetTight && invStrippedTight === targetTight)
    ) {
      if (!exact) exact = inv;
      scored.push({ item: inv, score: 100 });
      continue;
    }

    const tTokens = targetStripped.split(' ').filter(Boolean);
    const iTokens = invStrippedKey.split(' ').filter(Boolean);
    let overlap = 0;
    for (const tk of tTokens) {
      if (iTokens.includes(tk)) overlap += 2;
      else if (iTokens.some(ik => ik.includes(tk) || tk.includes(ik))) overlap += 1;
    }
    if (overlap >= 2) {
      scored.push({ item: inv, score: overlap });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    exact,
    suggestions: scored.slice(0, 5).map(s => s.item),
  };
}

export interface PartyMatchOption {
  name: string;
  phone: string;
  source: 'supplier' | 'khata' | 'contact';
  billCount?: number;
  score: number;
}

export function matchSupplierPartyByName(params: {
  queryName: string;
  purchases: SupplierPurchase[];
  khata?: KhataCustomer[];
  savedPhoneContacts?: SavedPhoneContact[];
  sales?: SaleRecord[];
  inventory?: InventoryItem[];
}): {
  bestMatch?: PartyMatchOption;
  candidates: PartyMatchOption[];
  status: 'empty' | 'exact' | 'confident' | 'ambiguous' | 'new';
} {
  const q = (params.queryName || '').trim();
  if (!q) {
    return { candidates: [], status: 'empty' };
  }

  const qLower = q.toLowerCase().replace(/\s+/g, ' ');
  const qTokens = qLower.split(/[^a-z0-9]+/).filter(Boolean);

  // Build unique directory prioritizing historical Suppliers first, then Khata/Contacts
  const pool = new Map<string, PartyMatchOption>();

  const supplierBillCounts = new Map<string, { name: string; phone: string; count: number }>();
  for (const p of params.purchases) {
    const cleanName = (p.partyName || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase().replace(/\s+/g, ' ');
    const prev = supplierBillCounts.get(key);
    if (!prev) {
      supplierBillCounts.set(key, {
        name: cleanName,
        phone: (p.partyPhone || '').trim(),
        count: 1,
      });
    } else {
      prev.count += 1;
      if (!prev.phone && p.partyPhone) prev.phone = p.partyPhone.trim();
    }
  }

  for (const [key, sup] of supplierBillCounts.entries()) {
    pool.set(key, {
      name: sup.name,
      phone: sup.phone,
      source: 'supplier',
      billCount: sup.count,
      score: 0,
    });
  }

  const mergedContacts = buildMergedContactDirectory({
    savedPhoneContacts: params.savedPhoneContacts || [],
    khata: params.khata || [],
    supplierPurchases: params.purchases,
    sales: params.sales || [],
    inventory: params.inventory || [],
  });

  for (const c of mergedContacts) {
    const cleanName = (c.name || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase().replace(/\s+/g, ' ');
    if (!pool.has(key)) {
      pool.set(key, {
        name: cleanName,
        phone: (c.phone || '').trim(),
        source: c.source === 'khata' ? 'khata' : c.source === 'supplier' ? 'supplier' : 'contact',
        score: 0,
      });
    }
  }

  const scored: PartyMatchOption[] = [];
  for (const entry of pool.values()) {
    const nLower = entry.name.toLowerCase().replace(/\s+/g, ' ');
    let score = 0;

    if (nLower === qLower) {
      score = 1000;
    } else if (nLower.startsWith(qLower)) {
      score = 400;
    } else if (nLower.includes(qLower)) {
      score = 250;
    } else {
      const nTokens = nLower.split(/[^a-z0-9]+/).filter(Boolean);
      let hits = 0;
      for (const qt of qTokens) {
        if (nTokens.some(nt => nt === qt)) hits += 60;
        else if (nTokens.some(nt => nt.startsWith(qt))) hits += 40;
        else if (nTokens.some(nt => nt.includes(qt))) hits += 20;
      }
      score = hits;
    }

    if (score > 0) {
      if (entry.source === 'supplier') score += 50 + Math.min(20, (entry.billCount || 0) * 2);
      scored.push({ ...entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const second = scored[1];

  if (!top) {
    return { candidates: [], status: 'new' };
  }

  if (top.score >= 1000) {
    return { bestMatch: top, candidates: scored.slice(0, 6), status: 'exact' };
  }

  if (top.score >= 250 && (!second || top.score - second.score >= 80)) {
    return { bestMatch: top, candidates: scored.slice(0, 6), status: 'confident' };
  }

  return { bestMatch: top, candidates: scored.slice(0, 6), status: 'ambiguous' };
}

export interface AnalyzedGroupedRowFromApi {
  groupId: string;
  brand: string;
  modelCode: string;
  officialFullName: string;
  formattedModelName: string;
  ram: string;
  storage: string;
  color: string;
  qty: number;
  imeis: string[];
  stickerIndices: number[];
  modelCandidates: string[];
  searchSources: Array<{ title: string; uri: string }>;
  needsReview: boolean;
  reviewReasons: string[];
  costPrice: number | null;
  matchedBillLine?: string;
}

export interface AnalyzePhotosApiResponse {
  stickers: Array<{
    imageIndex: number;
    brand: string;
    modelCode: string;
    officialFullName: string;
    formattedModelName: string;
    ram: string;
    storage: string;
    color: string;
    imei1: string;
    needsReview: boolean;
    reviewReasons: string[];
  }>;
  billItems: Array<{
    billImageIndex: number;
    rawName: string;
    ramHint: string;
    storageHint: string;
    qty: number;
    costPrice: number | null;
    unclearCost: boolean;
    rawLine: string;
    unclearReason: string;
  }>;
  groupedRows: AnalyzedGroupedRowFromApi[];
}

export function validateReviewImeisAgainstSoftware(params: {
  rowImeis: string[];
  allOtherDraftImeis: string[];
  inventory: InventoryItem[];
  imeiRecords: ImeiRecord[];
  sales: SaleRecord[];
  salesReturns: SalesReturnRecord[];
}): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const cleaned = params.rowImeis.map(im => (im || '').trim());
  const otherSet = new Set(params.allOtherDraftImeis.map(i => i.trim().toLowerCase()).filter(Boolean));
  const seenLocal = new Set<string>();

  cleaned.forEach((im, idx) => {
    if (!im) {
      issues.push(`IMEI #${idx + 1} is empty.`);
      return;
    }
    if (!/^\d{15}$/.test(im)) {
      issues.push(`IMEI #${idx + 1} ("${im}") must be strictly 15 digits.`);
      return;
    }
    const low = im.toLowerCase();
    if (seenLocal.has(low) || otherSet.has(low)) {
      issues.push(`IMEI #${idx + 1} (${im}) is duplicated.`);
      return;
    }
    seenLocal.add(low);
  });

  const valid15List = cleaned.filter(im => /^\d{15}$/.test(im));
  if (valid15List.length > 0) {
    const check = validateImeis({
      imeisToCheck: valid15List,
      inventory: params.inventory,
      imeiRecords: params.imeiRecords,
      sales: params.sales,
      salesReturns: params.salesReturns,
    });
    if (!check.valid && check.error) {
      issues.push(check.error);
    }
  }

  return {
    valid: issues.length === 0,
    issues: Array.from(new Set(issues)),
  };
}
