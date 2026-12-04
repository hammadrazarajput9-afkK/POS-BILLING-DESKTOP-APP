/**
 * WhatsApp Direct Invoice Sharing Helper
 * Formats rich, itemized bill text and opens WhatsApp chat via wa.me API
 */

import { SaleRecord, ShopSettings, SupplierPurchase } from '../types';

/**
 * Opens a WhatsApp URL reliably inside iframes and standard browsers without popup-blocker issues.
 */
export function openWhatsAppUrl(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Sanitizes phone number to international WhatsApp format (e.g. 03001234567 -> 923001234567).
 * Handles multi-number strings ("0300-1234567 / 0321-..."), 0092..., and +9203... typos.
 */
export function formatPhoneNumberForWhatsApp(phoneStr?: string): string {
  if (!phoneStr) return '';
  const segments = phoneStr.split(/[,/|;\n]+/).map(s => s.trim()).filter(Boolean);
  const candidate =
    segments.find(seg => seg.replace(/[^0-9]/g, '').length >= 10) ||
    segments.find(seg => seg.replace(/[^0-9]/g, '').length >= 7) ||
    phoneStr;

  let digits = candidate.replace(/[^0-9]/g, '');
  if (!digits || digits.length < 7) return '';

  // Strip international 00 prefix (e.g. 00923001234567 -> 923001234567)
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  // Fix double zero after 92 (e.g. 9203001234567 -> 923001234567)
  if (digits.startsWith('9203') && digits.length >= 13) {
    digits = '92' + digits.slice(3);
  }
  // If local Pakistani format starting with 03xx (11 digits)
  if (digits.startsWith('03') && digits.length === 11) {
    return '92' + digits.substring(1);
  }
  // If generic local format starting with 0 (e.g. 03xx or 021...)
  if (digits.startsWith('0') && digits.length >= 10) {
    return '92' + digits.substring(1);
  }
  // If local Pakistani without leading 0 (3001234567)
  if (digits.startsWith('3') && digits.length === 10) {
    return '92' + digits;
  }
  // If already prefixed with 92
  if (digits.startsWith('92') && digits.length >= 12) {
    return digits;
  }
  return digits.length >= 10 ? digits : '';
}

/**
 * Generates formatted invoice summary text for WhatsApp
 */
export function generateWhatsAppInvoiceText(sale: SaleRecord, settings: ShopSettings): string {
  const cur = settings.currency || 'Rs.';
  const grandTotal = sale.grandTotal || 0;
  const prevBalance = Math.max(0, sale.previousBalance || 0);
  const combinedTotal = grandTotal + prevBalance;
  const amountPaid = sale.amountPaid !== undefined ? sale.amountPaid : grandTotal;
  const amountDue = sale.amountDue !== undefined ? sale.amountDue : Math.max(0, grandTotal - amountPaid);
  const netBalanceDue = Math.max(0, combinedTotal - amountPaid);
  const totalQty = (sale.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
  const totalItemsCount = (sale.items || []).length;
  const isPaid = netBalanceDue <= 0;
  const isWholesale = sale.saleMode === 'wholesale';

  const statusEmoji = isPaid ? '✅ PAID' : amountPaid > 0 ? '⚠️ PARTIAL' : '🔴 UNPAID KHATA';
  const headerTitle = isWholesale ? `🏬 *WHOLESALE B2B INVOICE*` : `🧾 *${(settings.shopName || 'MOBILE SHOP').toUpperCase()}*`;

  const lines = [
    headerTitle,
    isWholesale ? `🏪 *Supplier:* ${settings.shopName || 'FMZ Friends Mobile Zone'}` : '',
    settings.tagline ? `_${settings.tagline}_` : '',
    settings.address ? `📍 ${settings.address}` : '',
    settings.phone ? `📞 ${settings.phone}` : '',
    `━━━━━━━━━━━━━━━━━━━━`,
    `📄 *Invoice #:* ${sale.invNo}`,
    `📅 *Date:* ${new Date(sale.date).toLocaleDateString()} ${new Date(sale.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    `👤 *Customer / Retailer:* ${sale.custName || 'Valued Buyer'}`,
    sale.retailerShopName ? `🏢 *Shop Name:* ${sale.retailerShopName}` : '',
    sale.retailerCity ? `🌆 *City:* ${sale.retailerCity}` : '',
    sale.retailerNtn ? `🆔 *NTN/GST:* ${sale.retailerNtn}` : '',
    sale.custPhone ? `📞 *Phone:* ${sale.custPhone}` : '',
    `💳 *Status:* ${statusEmoji}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📦 *${isWholesale ? 'WHOLESALE BULK ITEMS:' : 'ITEMS PURCHASED:'}*`,
    ...sale.items.map((item, idx) => {
      let itemLine = `${idx + 1}. *${item.name}*\n   Qty: ${item.qty} × ${cur} ${item.salePrice.toLocaleString()} = *${cur} ${(item.salePrice * item.qty).toLocaleString()}*`;
      if (item.boxCount && item.boxCount > 0) {
        itemLine += ` (📦 ${item.boxCount} Cartons/Boxes)`;
      }
      if (item.imei) {
        itemLine += `\n   📱 IMEI: \`${item.imei}\``;
      }
      return itemLine;
    }),
    `━━━━━━━━━━━━━━━━━━━━`,
    `📊 *Total Quantity:* ${totalQty} ${totalQty === 1 ? 'pc' : 'pcs'} (${totalItemsCount} ${totalItemsCount === 1 ? 'item' : 'items'})`,
    `💰 *Subtotal:* ${cur} ${sale.subtotal.toLocaleString()}`,
    sale.discount > 0 ? `🎁 *Discount / Tier:* -${cur} ${sale.discount.toLocaleString()}` : '',
    prevBalance > 0
      ? `🧾 *Current Bill:* ${cur} ${grandTotal.toLocaleString()}`
      : `⭐ *GRAND TOTAL:* *${cur} ${grandTotal.toLocaleString()}*`,
    prevBalance > 0 ? `📌 *Previous Balance:* +${cur} ${prevBalance.toLocaleString()}` : '',
    prevBalance > 0 ? `⭐ *TOTAL PAYABLE (Bill + Prev):* *${cur} ${combinedTotal.toLocaleString()}*` : '',
    `💵 *Paid Amount:* ${cur} ${amountPaid.toLocaleString()} (${sale.paymentMethod || 'Cash'})`,
    prevBalance > 0
      ? netBalanceDue > 0
        ? `⚠️ *Net Balance Due:* *${cur} ${netBalanceDue.toLocaleString()}*`
        : ''
      : amountDue > 0
      ? `⚠️ *Remaining Balance:* *${cur} ${amountDue.toLocaleString()}*`
      : '',
    sale.notes ? `📝 *Note:* ${sale.notes}` : '',
    `━━━━━━━━━━━━━━━━━━━━`,
    ...(Array.from(
      new Set([(settings.returnPolicy || '').trim(), (settings.receiptFooter || '').trim()].filter(Boolean))
    ).length > 0
      ? Array.from(
          new Set([(settings.returnPolicy || '').trim(), (settings.receiptFooter || '').trim()].filter(Boolean))
        )
      : ['🙏 Thank you for your business!']),
    `_Note: Please retain invoice for warranty or checking claims._`,
  ].filter(Boolean);

  return lines.join('\n');
}

/**
 * Opens WhatsApp directly with formatted invoice (optionally targeting a specific recipient number)
 */
export function shareInvoiceOnWhatsApp(
  sale: SaleRecord,
  settings: ShopSettings,
  targetPhoneOverride?: string
): void {
  const text = generateWhatsAppInvoiceText(sale, settings);
  const rawTarget = targetPhoneOverride !== undefined ? targetPhoneOverride : sale.custPhone;
  const cleanPhone = formatPhoneNumberForWhatsApp(rawTarget);
  const encodedText = encodeURIComponent(text);

  const url = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encodedText}`
    : `https://wa.me/?text=${encodedText}`;

  openWhatsAppUrl(url);
}

/**
 * Generates formatted Stock Inward / Supplier Purchase bill text for WhatsApp
 */
export function generateWhatsAppPurchaseText(purchase: SupplierPurchase, settings: ShopSettings): string {
  const cur = settings.currency || 'Rs.';
  const totalAmount = purchase.totalAmount || 0;
  const paidAmount = purchase.paidAmount || 0;
  const balanceDue = purchase.balanceDue !== undefined ? purchase.balanceDue : Math.max(0, totalAmount - paidAmount);
  const isReversed = purchase.status === 'REVERSED';
  const statusText = isReversed ? '🔴 REVERSED / CANCELLED' : balanceDue <= 0 ? '✅ FULLY PAID' : paidAmount > 0 ? '⚠️ PARTIAL PAID' : '🔴 DUE / PAYABLE';

  const lines = [
    `📦 *STOCK INWARD / SUPPLIER BILL*`,
    `🏪 *Receiver Shop:* ${settings.shopName || 'FMZ Friends Mobile Zone'}`,
    settings.phone ? `📞 *Shop Phone:* ${settings.phone}` : '',
    `━━━━━━━━━━━━━━━━━━━━`,
    `📄 *Bill #:* ${purchase.billNo}`,
    `📅 *Date:* ${new Date(purchase.date).toLocaleDateString()}`,
    `🏢 *Supplier / Party:* ${purchase.partyName}`,
    purchase.partyPhone ? `📞 *Party Phone:* ${purchase.partyPhone}` : '',
    `💳 *Status:* ${statusText}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📋 *INWARD ITEMS (${(purchase.items || []).length}):*`,
    ...(purchase.items || []).map((item, idx) => {
      const specs = [item.ram, item.storage, item.color].filter(Boolean).join(' / ');
      const imeiList = (item.imeis && item.imeis.length > 0)
        ? item.imeis.filter(Boolean).join(', ')
        : item.imei;
      let itemLine = `${idx + 1}. *${item.name}*${specs ? ` (${specs})` : ''}\n   Qty: ${item.qty} × ${cur} ${item.costPrice.toLocaleString()} = *${cur} ${(item.costPrice * item.qty).toLocaleString()}*`;
      if (imeiList) {
        itemLine += `\n   📱 IMEI: ${imeiList}`;
      }
      if (item.barcode) {
        itemLine += `\n   🔖 Code: ${item.barcode}`;
      }
      return itemLine;
    }),
    `━━━━━━━━━━━━━━━━━━━━`,
    `⭐ *TOTAL BILL:* *${cur} ${totalAmount.toLocaleString()}*`,
    `💵 *Paid Amount:* ${cur} ${paidAmount.toLocaleString()} (${purchase.paymentMethod || 'Cash'})`,
    balanceDue > 0 && !isReversed ? `⚠️ *Balance Due:* *${cur} ${balanceDue.toLocaleString()}*` : '',
    purchase.notes ? `📝 *Notes:* ${purchase.notes}` : '',
    `━━━━━━━━━━━━━━━━━━━━`,
    `Generated by ${settings.shopName || 'FMZ Friends Mobile Zone'}`,
  ].filter(Boolean);

  return lines.join('\n');
}

/**
 * Opens WhatsApp directly with formatted Stock Inward / Supplier Purchase bill
 */
export function sharePurchaseOnWhatsApp(purchase: SupplierPurchase, settings: ShopSettings): void {
  const text = generateWhatsAppPurchaseText(purchase, settings);
  const cleanPhone = formatPhoneNumberForWhatsApp(purchase.partyPhone);
  const encodedText = encodeURIComponent(text);

  const url = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encodedText}`
    : `https://wa.me/?text=${encodedText}`;

  openWhatsAppUrl(url);
}
