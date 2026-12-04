import { KhataCustomer, KhataTransaction, SaleRecord, SalesReturnRecord } from '../types';

export function normalizePhoneDigits(phone?: string): string {
  return (phone || '').replace(/[^0-9]/g, '');
}

export function phonesLooselyMatch(a?: string, b?: string): boolean {
  const da = normalizePhoneDigits(a);
  const db = normalizePhoneDigits(b);
  if (da.length < 7 || db.length < 7) return false;
  if (da === db) return true;
  const tailLen = Math.min(10, da.length, db.length);
  return tailLen >= 7 && da.slice(-tailLen) === db.slice(-tailLen);
}

export function doesSaleBelongToCustomer(
  sale: SaleRecord,
  customer: Pick<KhataCustomer, 'id' | 'name' | 'phone' | 'phone2' | 'shopName'>
): boolean {
  if (sale.khataCustomerId && sale.khataCustomerId === customer.id) return true;
  if (phonesLooselyMatch(sale.custPhone, customer.phone)) return true;
  if (customer.phone2 && phonesLooselyMatch(sale.custPhone, customer.phone2)) return true;

  const normCustName = (customer.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const normSaleName = (sale.custName || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (normCustName && normSaleName && normCustName === normSaleName) return true;

  const normCustShop = (customer.shopName || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const normSaleShop = (sale.retailerShopName || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (normCustShop && normSaleShop && normCustShop === normSaleShop) return true;

  return false;
}

const CLEAR_MANUAL_NOTE_REGEX = /^(opening balance|payment of |payment received|credit balance added|manual )/i;
const CART_NOTE_PATTERN_REGEX = /(INV-[A-Z0-9-]+|Invoice\s*#|Inv\s*#\s*[A-Z0-9-]+|POS\s*(Credit\s*)?Sale|Cart\s*Sale|Sale\s*#[A-Z0-9-]+|^Reversed:\s)/i;

function extractCandidateInvNo(note: string): string | null {
  const invMatch =
    note.match(/(INV-[A-Z0-9-]+)/i) ||
    note.match(/Invoice\s*#?\s*([A-Z0-9-]{4,})/i) ||
    note.match(/Inv(?:oice)?\s*#?\s*([A-Z0-9-]{4,})/i) ||
    note.match(/Sale\s*#?\s*([A-Z0-9-]{4,})/i) ||
    note.match(/Bill\s*#?\s*([A-Z0-9-]{4,})/i) ||
    note.match(/#([A-Z0-9-]{4,})/i);
  return invMatch && invMatch[1] ? invMatch[1].trim().toLowerCase() : null;
}

function noteMentionsSaleItems(noteLower: string, sale: SaleRecord): boolean {
  if (!noteLower || !sale.items || sale.items.length === 0) return false;
  return sale.items.some(item => {
    const itemName = (item.name || '').trim().toLowerCase();
    return itemName.length >= 3 && noteLower.includes(itemName);
  });
}

function getSaleEffectiveCreditAmount(sale: SaleRecord): number {
  if (typeof sale.amountDue === 'number' && sale.amountDue > 0) {
    return sale.amountDue;
  }
  const grandTotal = Number(sale.grandTotal) || 0;
  const amountPaid = Number(sale.amountPaid) || 0;
  const computedDue = Math.max(0, grandTotal - amountPaid);
  if (computedDue > 0) return computedDue;
  if (
    sale.invoiceType === 'credit' ||
    String(sale.paymentMethod || '').toLowerCase().includes('credit')
  ) {
    return grandTotal;
  }
  return 0;
}

export function findLinkedSaleForTx(
  tx: KhataTransaction,
  customerPool: SaleRecord[],
  allSalesPool: SaleRecord[]
): SaleRecord | undefined {
  // 1. Direct invoice link saved on transaction
  if (tx.originalInvNo) {
    const targetOrig = tx.originalInvNo.trim().toLowerCase();
    const byOrig =
      customerPool.find(s => s.invNo.trim().toLowerCase() === targetOrig) ||
      allSalesPool.find(s => s.invNo.trim().toLowerCase() === targetOrig);
    if (byOrig) return byOrig;
  }

  // 2. Invoice number referenced inside transaction note
  const noteStr = tx.note || '';
  const extractedInv = extractCandidateInvNo(noteStr);
  if (extractedInv) {
    const byInv =
      customerPool.find(s => s.invNo.trim().toLowerCase() === extractedInv) ||
      allSalesPool.find(s => s.invNo.trim().toLowerCase() === extractedInv);
    if (byInv) return byInv;
  }

  // Explicitly manual entries without invoice ref should stay manual
  if (tx.entrySource === 'manual') {
    return undefined;
  }

  const trimmedNote = noteStr.trim();
  const noteLower = trimmedNote.toLowerCase();
  if (CLEAR_MANUAL_NOTE_REGEX.test(trimmedNote) && !CART_NOTE_PATTERN_REGEX.test(trimmedNote)) {
    return undefined;
  }

  const txTime = new Date(tx.date).getTime();
  const txDay = tx.date ? tx.date.substring(0, 10) : '';
  const txLocalDay = !isNaN(txTime) ? new Date(txTime).toLocaleDateString('en-CA') : '';

  const isSameDayish = (saleDateStr?: string): { sameDay: boolean; diffMs: number } => {
    if (!saleDateStr) return { sameDay: false, diffMs: Infinity };
    const sTime = new Date(saleDateStr).getTime();
    const diffMs = !isNaN(txTime) && !isNaN(sTime) ? Math.abs(sTime - txTime) : Infinity;
    const sDay = saleDateStr.substring(0, 10);
    const sLocalDay = !isNaN(sTime) ? new Date(sTime).toLocaleDateString('en-CA') : '';
    const sameDay =
      (Boolean(txDay) && sDay === txDay) ||
      (Boolean(txLocalDay) && sLocalDay === txLocalDay) ||
      diffMs <= 24 * 60 * 60 * 1000;
    return { sameDay, diffMs };
  };

  // 3. Legacy credit sales saved from Cart (may lack originalInvNo / entrySource)
  if (tx.type === 'credit') {
    const scoreCandidates = (pool: SaleRecord[], allowLooseDate: boolean) => {
      const scored: Array<{ sale: SaleRecord; score: number; diffMs: number }> = [];
      for (const s of pool) {
        if (s.status === 'CANCELLED') continue;
        const creditAmt = getSaleEffectiveCreditAmount(s);
        const totalAmt = Number(s.grandTotal) || 0;
        const matchesCreditAmt = creditAmt > 0 && Math.abs(creditAmt - tx.amount) < 1;
        const matchesTotalAmt = totalAmt > 0 && Math.abs(totalAmt - tx.amount) < 1;
        if (!matchesCreditAmt && !matchesTotalAmt) continue;

        const { sameDay, diffMs } = isSameDayish(s.date);
        const hasItemMatch = noteMentionsSaleItems(noteLower, s);
        const isTightTime = diffMs <= 10 * 60 * 1000;

        if (!allowLooseDate) {
          if (!isTightTime && !sameDay && !hasItemMatch) continue;
        } else {
          // Cross-customer global fallback: only match if tight timestamp (<= 3 mins) or item name match within 24h
          if (diffMs > 3 * 60 * 1000 && !(hasItemMatch && sameDay)) continue;
        }

        let score = 0;
        if (matchesCreditAmt) score += 4;
        if (s.invoiceType === 'credit') score += 2;
        if (hasItemMatch) score += 6;
        if (diffMs <= 60 * 1000) score += 5;
        else if (diffMs <= 10 * 60 * 1000) score += 3;
        else if (sameDay) score += 1;

        scored.push({ sale: s, score, diffMs });
      }

      scored.sort((a, b) => b.score - a.score || a.diffMs - b.diffMs);
      return scored[0]?.sale;
    };

    const customerMatch = scoreCandidates(customerPool, false);
    if (customerMatch) return customerMatch;

    const globalMatch = scoreCandidates(allSalesPool, true);
    if (globalMatch) return globalMatch;
  }

  // 4. Checkout-time partial payment entries recorded automatically from Cart
  if (tx.type === 'payment') {
    const pool = customerPool.length > 0 ? customerPool : allSalesPool;
    const candidates = pool
      .filter(s => {
        if (s.status === 'CANCELLED') return false;
        const paid = Number(s.amountPaid) || 0;
        if (paid <= 0 || Math.abs(paid - tx.amount) >= 1) return false;
        const sTime = new Date(s.date).getTime();
        const diffMs = !isNaN(txTime) && !isNaN(sTime) ? Math.abs(sTime - txTime) : Infinity;
        return diffMs <= 3 * 60 * 1000;
      })
      .sort((a, b) => {
        const da = Math.abs(new Date(a.date).getTime() - txTime);
        const db = Math.abs(new Date(b.date).getTime() - txTime);
        return da - db;
      });
    if (candidates[0]) return candidates[0];
  }

  return undefined;
}

export function findLinkedReturnForTx(
  tx: KhataTransaction,
  pool: SalesReturnRecord[]
): SalesReturnRecord | undefined {
  if (tx.returnNo) {
    const byRetNo = pool.find(
      r => r.returnNo.trim().toLowerCase() === tx.returnNo!.trim().toLowerCase()
    );
    if (byRetNo) return byRetNo;
  }
  const noteStr = tx.note || '';
  const retMatch = noteStr.match(/(RET-[A-Z0-9-]+)/i);
  if (retMatch && retMatch[1]) {
    const targetRet = retMatch[1].trim().toLowerCase();
    const byNoteRet = pool.find(r => r.returnNo.trim().toLowerCase() === targetRet);
    if (byNoteRet) return byNoteRet;
  }
  return undefined;
}

export function resolveTxOrigin(
  tx: KhataTransaction,
  linkedSale?: SaleRecord,
  linkedReturn?: SalesReturnRecord
): 'cart' | 'return' | 'manual' {
  const isSalesReturn =
    tx.entrySource === 'return' ||
    tx.type === 'debit' ||
    Boolean(tx.returnNo) ||
    Boolean(linkedReturn) ||
    (tx.note || '').toLowerCase().includes('sales return');

  if (isSalesReturn) return 'return';
  if (tx.entrySource === 'manual') return 'manual';
  if (
    tx.entrySource === 'cart' ||
    Boolean(linkedSale) ||
    Boolean(tx.originalInvNo) ||
    CART_NOTE_PATTERN_REGEX.test(tx.note || '')
  ) {
    return 'cart';
  }
  return 'manual';
}
