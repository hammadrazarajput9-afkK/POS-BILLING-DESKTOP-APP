import { KhataCustomer, KhataTransaction, SaleRecord, SalesReturnRecord } from '../types';

export function normalizePhoneTail(phone?: string): string {
  const digits = (phone || '').replace(/[^0-9]/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function phonesMatch(a?: string, b?: string): boolean {
  const ta = normalizePhoneTail(a);
  const tb = normalizePhoneTail(b);
  return ta.length >= 7 && tb.length >= 7 && ta === tb;
}

export function buildCustomerSalesPool(
  customer: KhataCustomer | null | undefined,
  sales: SaleRecord[] = []
): SaleRecord[] {
  if (!customer || !sales || sales.length === 0) return [];
  const normName = (customer.name || '').trim().toLowerCase();
  const normShop = (customer.shopName || '').trim().toLowerCase();

  return sales.filter(s => {
    if (s.khataCustomerId && s.khataCustomerId === customer.id) return true;
    if (phonesMatch(s.custPhone, customer.phone) || phonesMatch(s.custPhone, customer.phone2)) {
      return true;
    }
    const sName = (s.custName || '').trim().toLowerCase();
    const sShop = (s.retailerShopName || '').trim().toLowerCase();
    if (normName && sName && sName === normName) return true;
    if (normShop && sShop && sShop === normShop) return true;
    return false;
  });
}

export function extractInvoiceTokensFromNote(note?: string): string[] {
  const str = (note || '').trim();
  if (!str) return [];
  const tokens = new Set<string>();

  const patterns = [
    /(INV-[A-Z0-9-]+)/gi,
    /(?:Invoice|Inv|Bill)\s*#?\s*:?\s*([A-Z0-9-]{4,})/gi,
    /#([A-Z0-9-]{4,})/gi,
  ];

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(str)) !== null) {
      if (m[1]) {
        const cleaned = m[1].trim().replace(/[.,;:!?)]+$/, '');
        if (cleaned.length >= 4) tokens.add(cleaned.toLowerCase());
      }
    }
  }

  return Array.from(tokens);
}

export function isSameCalendarDay(dateA?: string, dateB?: string): boolean {
  if (!dateA || !dateB) return false;
  if (dateA.substring(0, 10) === dateB.substring(0, 10)) return true;
  const da = new Date(dateA);
  const db = new Date(dateB);
  if (isNaN(da.getTime()) || isNaN(db.getTime())) return false;
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export function getSaleEffectiveDueAmount(sale: SaleRecord): number {
  if (typeof sale.amountDue === 'number' && sale.amountDue > 0) {
    return sale.amountDue;
  }
  if (sale.invoiceType === 'credit') {
    if (typeof sale.amountPaid === 'number') {
      return Math.max(0, (sale.grandTotal || 0) - sale.amountPaid);
    }
    return Math.max(0, sale.grandTotal || 0);
  }
  return 0;
}

function normalizeSummaryText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function scoreSaleItemSummaryMatch(note: string, sale: SaleRecord): number {
  const cleanNote = normalizeSummaryText(note);
  if (!cleanNote || !sale.items || sale.items.length === 0) return 0;

  const fullSummary = sale.items
    .map(it => `${it.name}${it.variantLabel ? ` (${it.variantLabel})` : ''} x${it.qty}`)
    .join(', ');
  const plainSummary = sale.items.map(it => `${it.name} x${it.qty}`).join(', ');

  const normFull = normalizeSummaryText(fullSummary);
  const normPlain = normalizeSummaryText(plainSummary);
  if (normFull && cleanNote === normFull) return 100;
  if (normPlain && cleanNote === normPlain) return 95;
  if (normFull && (cleanNote.includes(normFull) || normFull.includes(cleanNote))) return 80;

  let matchedItems = 0;
  for (const it of sale.items) {
    const itemNameNorm = normalizeSummaryText(it.name || '');
    if (itemNameNorm.length >= 3 && cleanNote.includes(itemNameNorm)) {
      matchedItems++;
    }
  }
  if (matchedItems === sale.items.length && matchedItems > 0) return 60;
  if (matchedItems > 0) return 30;

  return 0;
}

export function isExplicitReturnTransaction(
  tx: KhataTransaction,
  linkedReturn?: SalesReturnRecord
): boolean {
  if (tx.entrySource === 'return') return true;
  if (tx.returnNo || linkedReturn) return true;
  const noteLower = (tx.note || '').toLowerCase();
  if (noteLower.includes('sales return') || noteLower.includes('ret-')) return true;
  return false;
}

export function findLinkedSaleForTx(
  tx: KhataTransaction,
  customerPool: SaleRecord[],
  allSalesPool: SaleRecord[]
): SaleRecord | undefined {
  if (tx.entrySource === 'manual') return undefined;

  const noteStr = tx.note || '';
  const noteLower = noteStr.toLowerCase();

  // Opening balance or manual settlement notes are never POS Cart sales unless explicitly tagged
  if (tx.entrySource !== 'cart' && noteLower.startsWith('opening balance')) {
    return undefined;
  }

  // 1. Direct originalInvNo match (highest reliability)
  if (tx.originalInvNo) {
    const targetOrig = tx.originalInvNo.trim().toLowerCase();
    const byOrig =
      customerPool.find(s => s.invNo.trim().toLowerCase() === targetOrig) ||
      allSalesPool.find(s => s.invNo.trim().toLowerCase() === targetOrig);
    if (byOrig) return byOrig;
  }

  // 2. Invoice reference parsed from transaction note
  const invTokens = extractInvoiceTokensFromNote(noteStr);
  for (const token of invTokens) {
    const byToken =
      customerPool.find(s => s.invNo.trim().toLowerCase() === token) ||
      allSalesPool.find(s => s.invNo.trim().toLowerCase() === token);
    if (byToken) return byToken;
  }

  // 3. Heuristic matching for legacy Cart entries without originalInvNo / entrySource
  const isReversalDebit =
    tx.type === 'debit' &&
    (tx.entrySource === 'cart' ||
      noteLower.includes('cancelled') ||
      noteLower.includes('voided') ||
      noteLower.includes('deleted') ||
      noteLower.includes('reversed') ||
      noteLower.includes('invoice'));

  if (tx.type !== 'credit' && !isReversalDebit && tx.entrySource !== 'cart') {
    return undefined;
  }

  const txTime = new Date(tx.date).getTime();
  const hasValidTxTime = !isNaN(txTime);

  const scoreCandidate = (s: SaleRecord, isCustomerPool: boolean): number => {
    if (s.status === 'CANCELLED' && !isReversalDebit) return -1;

    const sTime = new Date(s.date).getTime();
    const diffMs = hasValidTxTime && !isNaN(sTime) ? Math.abs(sTime - txTime) : Infinity;
    const sameDay = isSameCalendarDay(tx.date, s.date);
    const dueAmt = getSaleEffectiveDueAmount(s);
    const dueMatches = dueAmt > 0 && Math.abs(dueAmt - tx.amount) < 1;
    const totalMatches = (s.grandTotal || 0) > 0 && Math.abs((s.grandTotal || 0) - tx.amount) < 1;
    const itemScore = scoreSaleItemSummaryMatch(noteStr, s);

    // Must have either matching due/grandTotal or strong product summary match + credit/cart signal
    if (!dueMatches && !totalMatches && itemScore < 60) {
      return -1;
    }

    // In global allSalesPool fallback, require very tight timestamp OR exact item+amount+day match
    if (!isCustomerPool) {
      const tightTime = diffMs <= 3 * 60 * 1000 && (dueMatches || (s.invoiceType === 'credit' && totalMatches));
      const strongItemAndDay = sameDay && itemScore >= 60 && (dueMatches || totalMatches);
      if (!tightTime && !strongItemAndDay) return -1;
    }

    let score = 0;
    if (s.invoiceType === 'credit') score += 25;
    if (dueMatches) score += 45;
    else if (totalMatches) score += 20;

    if (itemScore > 0) score += itemScore;

    if (diffMs <= 60 * 1000) score += 60;
    else if (diffMs <= 10 * 60 * 1000) score += 45;
    else if (diffMs <= 2 * 60 * 60 * 1000) score += 30;
    else if (sameDay) score += 20;
    else if (itemScore < 60) {
      // Different day and no strong item summary match -> too risky, could be a manual entry of same amount
      return -1;
    }

    return score >= 65 ? score : -1;
  };

  const rankPool = (pool: SaleRecord[], isCustomerPool: boolean): SaleRecord | undefined => {
    const scored = pool
      .map(s => ({ sale: s, score: scoreCandidate(s, isCustomerPool) }))
      .filter(entry => entry.score > 0);
    if (scored.length === 0) return undefined;
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const da = Math.abs(new Date(a.sale.date).getTime() - txTime);
      const db = Math.abs(new Date(b.sale.date).getTime() - txTime);
      return da - db;
    });
    return scored[0].sale;
  };

  return rankPool(customerPool, true) || rankPool(allSalesPool, false);
}

export function classifyLedgerEntryOrigin(
  tx: KhataTransaction,
  linkedSale?: SaleRecord,
  linkedReturn?: SalesReturnRecord
): 'cart' | 'return' | 'manual' {
  if (isExplicitReturnTransaction(tx, linkedReturn)) {
    return 'return';
  }
  if (tx.entrySource === 'manual') {
    return 'manual';
  }
  const noteStr = tx.note || '';
  if (
    tx.entrySource === 'cart' ||
    Boolean(linkedSale) ||
    Boolean(tx.originalInvNo) ||
    /(INV-[A-Z0-9-]+|(?:Invoice|Inv|Bill)\s*#?\s*[A-Z0-9-]{4,})/i.test(noteStr)
  ) {
    return 'cart';
  }
  return 'manual';
}

export function getDisplayLedgerNote(
  tx: KhataTransaction,
  linkedSale?: SaleRecord
): string {
  const note = tx.note || '';
  if (linkedSale && linkedSale.items && linkedSale.items.length > 0 && tx.type === 'credit') {
    return linkedSale.items
      .map(it => `${it.name}${it.variantLabel ? ` (${it.variantLabel})` : ''} x${it.qty}`)
      .join(', ');
  }
  if (note.includes('Invoice #') || note.includes('INV-')) {
    const cleaned = note.replace(/Invoice\s*#?[A-Z0-9-]+(\s*\(\d+\s*items\))?/gi, '').trim();
    if (cleaned) return cleaned;
    return tx.type === 'credit' ? 'POS Cart Credit Sale' : 'Payment Received';
  }
  return note;
}
