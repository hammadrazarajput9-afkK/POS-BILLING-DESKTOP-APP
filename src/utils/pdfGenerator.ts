import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { AppData, SaleRecord, InventoryItem, KhataCustomer, ExpenseItem, ActivityLog, SupplierPurchase } from '../types';
import { getEffectiveSaleFigures } from './profitCalculator';
import { getActiveSoldImeiMap } from './imeiManager';

export type DateFilterType = 'today' | 'weekly' | 'monthly' | 'sixMonths' | 'yearly' | 'custom';

export interface DateFilterRange {
  type: DateFilterType;
  startDate?: string;
  endDate?: string;
}

export function getDateFilterBounds(range: DateFilterRange): { start: Date; end: Date; label: string } {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  let label = 'Today';

  switch (range.type) {
    case 'today':
      label = `Today (${now.toLocaleDateString()})`;
      break;
    case 'weekly':
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      start.setHours(0, 0, 0, 0);
      label = `Last 7 Days (${start.toLocaleDateString()} - ${end.toLocaleDateString()})`;
      break;
    case 'monthly':
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      label = `This Month (${start.toLocaleDateString()} - ${end.toLocaleDateString()})`;
      break;
    case 'sixMonths':
      start = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate(), 0, 0, 0, 0);
      label = `Last 6 Months (${start.toLocaleDateString()} - ${end.toLocaleDateString()})`;
      break;
    case 'yearly':
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      label = `Year ${now.getFullYear()}`;
      break;
    case 'custom': {
      const parseLocalDate = (raw: string): Date => {
        const p = raw.split('-').map(Number);
        if (p.length === 3 && !isNaN(p[0]) && !isNaN(p[1]) && !isNaN(p[2])) {
          return new Date(p[0], p[1] - 1, p[2]);
        }
        return new Date(raw);
      };
      if (range.startDate) {
        start = parseLocalDate(range.startDate);
        start.setHours(0, 0, 0, 0);
      }
      if (range.endDate) {
        const customEnd = parseLocalDate(range.endDate);
        customEnd.setHours(23, 59, 59, 999);
        label = `Custom (${start.toLocaleDateString()} - ${customEnd.toLocaleDateString()})`;
        return { start, end: customEnd, label };
      }
      label = `Custom (From ${start.toLocaleDateString()})`;
      break;
    }
  }

  return { start, end, label };
}

export interface GeneratePdfOptions {
  tab: 'sales' | 'inventory' | 'khata' | 'expenses' | 'activity' | 'dailyClosing' | 'purchases' | 'pnl' | 'top_products';
  dateFilter: DateFilterRange;
  data: AppData;
  categoryFilter?: string; // 'all' or specific category name
  stockStatusFilter?: 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
  includePartyDetails?: boolean;
  includeCostValuation?: boolean;
}

/**
 * Deduplicate and clean IMEIs across single item and variants (splits comma/newline-separated IMEIs)
 */
function extractUniqueImeis(item: InventoryItem, soldImeiSet?: Set<string>): string[] {
  const rawList: string[] = [];

  const pushTokens = (val?: string | string[]) => {
    if (!val) return;
    const arr = Array.isArray(val) ? val : [val];
    for (const entry of arr) {
      if (!entry) continue;
      const parts = String(entry).split(/[,;\r\n]+/);
      for (const p of parts) {
        const clean = p.trim();
        if (clean) rawList.push(clean);
      }
    }
  };

  // Check variants first
  if (Array.isArray(item.variants) && item.variants.length > 0) {
    for (const v of item.variants) {
      pushTokens(v.imeis);
    }
  }

  // Check item.imeis array & item.imei string
  pushTokens(item.imeis);
  pushTokens(item.imei);

  // Deduplicate strictly and exclude IMEIs already marked SOLD in imeiRecords
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const clean of rawList) {
    const normalizedKey = clean.replace(/[^0-9a-zA-Z]/g, '').toLowerCase() || clean.toLowerCase();
    if (soldImeiSet && soldImeiSet.has(normalizedKey)) continue;
    if (!seen.has(normalizedKey)) {
      seen.add(normalizedKey);
      unique.push(clean);
    }
  }

  return unique;
}

/**
 * Intelligent lookup to identify supplier / purchase party for any inventory item or IMEI
 */
function resolveItemSupplier(
  item: InventoryItem,
  data: AppData,
  imeis: string[]
): { partyName: string; billNo?: string } {
  const anyItem = item as any;
  if (anyItem.supplier) return { partyName: String(anyItem.supplier) };
  if (anyItem.partyName) return { partyName: String(anyItem.partyName) };
  if (anyItem.purchaseParty) return { partyName: String(anyItem.purchaseParty), billNo: anyItem.purchaseBillNo };

  // 1. Check permanent imeiRecords
  const imeiRecords = (data as any).imeiRecords as Array<{ imei: string; purchaseParty?: string; purchaseBillNo?: string }> | undefined;
  if (imeiRecords && Array.isArray(imeiRecords) && imeis.length > 0) {
    for (const imei of imeis) {
      const match = imeiRecords.find(r => r.imei === imei && r.purchaseParty);
      if (match?.purchaseParty) {
        return { partyName: match.purchaseParty, billNo: match.purchaseBillNo };
      }
    }
  }

  // 2. Check supplierPurchases stock inward bills
  const purchases = data.supplierPurchases || [];
  if (purchases.length > 0) {
    // Check by IMEI in purchases
    if (imeis.length > 0) {
      for (const p of purchases) {
        if (p.status === 'REVERSED') continue;
        for (const pi of (p.items || [])) {
          const piImeis = [pi.imei, ...(pi.imeis || [])].filter(Boolean);
          if (imeis.some(uImei => piImeis.includes(uImei))) {
            return { partyName: p.partyName, billNo: p.billNo };
          }
        }
      }
    }

    // Check by Item ID or Item Name
    for (const p of purchases) {
      if (p.status === 'REVERSED') continue;
      const found = (p.items || []).find(pi =>
        (pi.id && pi.id === item.id) ||
        (pi.name && pi.name.trim().toLowerCase() === item.name.trim().toLowerCase()) ||
        (pi.barcode && item.barcode && pi.barcode === item.barcode)
      );
      if (found) {
        return { partyName: p.partyName, billNo: p.billNo };
      }
    }
  }

  // 3. Check purchasesLedger entries
  const ledger = data.purchasesLedger || [];
  for (const pl of ledger) {
    if (pl.isReversed) continue;
    if (pl.itemTitle && pl.itemTitle.toLowerCase().includes(item.name.toLowerCase())) {
      const match = pl.itemTitle.match(/\(([^)]+)\)$/);
      if (match && match[1]) {
        return { partyName: match[1] };
      }
    }
  }

  return { partyName: 'Direct Stock / Opening' };
}

/**
 * Universal PDF Report Generator
 */
export async function generatePdfReport({
  tab,
  dateFilter,
  data,
  categoryFilter = 'all',
  stockStatusFilter = 'all',
  includePartyDetails = true,
  includeCostValuation = true,
}: GeneratePdfOptions): Promise<void> {
  const { start, end, label: filterLabel } = getDateFilterBounds(dateFilter);
  const isLandscape = tab === 'inventory';
  const doc = new jsPDF({
    orientation: isLandscape ? 'landscape' : 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const currency = data.settings.currency || 'Rs.';
  const shopName = (data.settings.shopName || 'FMZ FRIENDS MOBILE ZONE').toUpperCase();
  const address = data.settings.address || 'Mobile Market, Main Bazar';
  const phone = data.settings.phone || '';
  const tagline = data.settings.tagline || 'Mobile Sales, Accessories & Complete Stock Audit Suite';

  // --- HEADER SECTION ---
  // Deep Royal Navy Header Background
  doc.setFillColor(15, 23, 42); // #0f172a
  doc.rect(0, 0, pageWidth, 28, 'F');

  // Gold / Amber Accent Stripe
  doc.setFillColor(245, 158, 11); // #f59e0b
  doc.rect(0, 27, pageWidth, 1.5, 'F');

  // Shop Name & Subtitle
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(shopName, 14, 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225); // Slate 300
  doc.text(tagline, 14, 16.5);
  doc.text(`Address: ${address}  |  Ph: ${phone}`, 14, 21.5);

  // Report Tag Pill in Top Right
  const generatedAt = new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  doc.setFontSize(7.5);
  doc.setTextColor(226, 232, 240);
  doc.text(`Generated: ${generatedAt}`, pageWidth - 14, 11, { align: 'right' });

  const scopeLabel = tab === 'inventory'
    ? 'Stock & IMEI Sheet'
    : `Period: ${filterLabel}`;
  doc.text(scopeLabel, pageWidth - 14, 17, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(245, 158, 11); // Gold
  doc.text(
    tab === 'inventory' ? 'OFFICIAL INVENTORY REPORT' : 'CERTIFIED FINANCIAL REPORT',
    pageWidth - 14,
    23,
    { align: 'right' }
  );

  let yCursor = 36;

  // --- TAB SPECIFIC CONTENT BUILDER ---
  if (tab === 'sales') {
    // 1. Filter Sales within range
    const filteredSales = data.sales.filter(s => {
      if (s.status === 'CANCELLED') return false;
      const sDate = new Date(s.date).getTime();
      return sDate >= start.getTime() && sDate <= end.getTime();
    });

    const totalRevenue = filteredSales.reduce((acc, s) => acc + s.grandTotal, 0);
    const totalRefundedSum = filteredSales.reduce((acc, s) => acc + getEffectiveSaleFigures(s).returnedAmount, 0);
    const netRevenue = filteredSales.reduce((acc, s) => acc + getEffectiveSaleFigures(s).revenue, 0);
    const netCost = filteredSales.reduce((acc, s) => acc + getEffectiveSaleFigures(s).cost, 0);
    const totalProfit = Math.max(0, netRevenue - netCost);
    const profitMargin = netRevenue > 0 ? Math.round((totalProfit / netRevenue) * 100) : 0;

    const cashSales = filteredSales
      .filter(s => (s.paymentMethod || 'Cash').toLowerCase() === 'cash')
      .reduce((acc, s) => acc + (s.amountPaid !== undefined ? s.amountPaid : s.grandTotal), 0);

    const digitalSales = filteredSales
      .filter(s => (s.paymentMethod || 'Cash').toLowerCase() !== 'cash')
      .reduce((acc, s) => acc + (s.amountPaid !== undefined ? s.amountPaid : s.grandTotal), 0);

    const creditDue = filteredSales
      .filter(s => s.invoiceType === 'credit')
      .reduce((acc, s) => acc + (s.amountDue || 0), 0);

    // Title
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('SALES REVENUE & PROFIT AUDIT REPORT', 14, yCursor);
    yCursor += 6;

    // KPI Summary Box
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, pageWidth - 28, 22, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(totalRefundedSum > 0 ? 'NET REVENUE (POST-RETURNS)' : 'TOTAL REVENUE', 20, yCursor + 7);
    doc.text('NET PROFIT MARGIN', 75, yCursor + 7);
    doc.text('CASH VS ONLINE', 130, yCursor + 7);
    doc.text('CREDIT/UDHARI', pageWidth - 20, yCursor + 7, { align: 'right' });

    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`${currency} ${netRevenue.toLocaleString()}`, 20, yCursor + 15);
    doc.setTextColor(16, 185, 129); // Green
    doc.text(`${currency} ${totalProfit.toLocaleString()} (${profitMargin}%)`, 75, yCursor + 15);
    doc.setTextColor(37, 99, 235); // Blue
    doc.text(`Cash: ${currency} ${cashSales.toLocaleString()} | Digital: ${currency} ${digitalSales.toLocaleString()}`, 130, yCursor + 15);
    doc.setTextColor(225, 29, 72); // Rose
    doc.text(`${currency} ${creditDue.toLocaleString()}`, pageWidth - 20, yCursor + 15, { align: 'right' });

    yCursor += 28;

    // Table of Sales
    const tableRows = filteredSales.map((s, idx) => {
      const eff = getEffectiveSaleFigures(s);
      const isFullRet = eff.isFullReturn;
      const isPartRet = eff.isPartialReturn;
      const itemSummaries = s.items
        .map(i => `${i.name} (x${i.qty})${i.imei ? ' [IMEI: ' + i.imei + ']' : ''}${i.returnedQty ? ' (Returned: ' + i.returnedQty + ')' : ''}`)
        .join(', ');

      return [
        (idx + 1).toString(),
        new Date(s.date).toLocaleDateString() + ' ' + new Date(s.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isFullRet ? `[RETURNED] ${s.invNo}` : isPartRet ? `[PART-RET] ${s.invNo}` : s.invNo,
        s.custName || 'Walk-in Customer',
        itemSummaries || 'N/A',
        s.paymentMethod || 'Cash',
        isFullRet ? `${currency} 0 (Refunded)` : `${currency} ${eff.revenue.toLocaleString()}`,
        `${currency} ${Math.max(0, eff.profit).toLocaleString()}`,
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Date & Time', 'Inv #', 'Customer', 'Items Sold & IMEI', 'Channel', 'Total', 'Profit']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 7,
        cellPadding: 2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 24 },
        2: { cellWidth: 16 },
        3: { cellWidth: 24 },
        4: { cellWidth: 55 },
        5: { cellWidth: 16 },
        6: { cellWidth: 20, halign: 'right' },
        7: { cellWidth: 19, halign: 'right' },
      },
      foot: [
        ['', 'TOTALS', `${filteredSales.length} Bills`, '', '', '', `${currency} ${totalRevenue.toLocaleString()}`, `${currency} ${totalProfit.toLocaleString()}`]
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });

  } else if (tab === 'inventory') {
    // 2. Clean Inventory & IMEI Stock PDF
    const isAdminUser = (data.currentRole || 'admin') === 'admin';
    const showFinancials = isAdminUser && includeCostValuation;
    let targetInventory = data.inventory || [];

    // Filter by Category if specified
    if (categoryFilter && categoryFilter !== 'all') {
      targetInventory = targetInventory.filter(
        i => (i.category || '').trim().toLowerCase() === categoryFilter.trim().toLowerCase()
      );
    }

    // Filter by Stock Status if specified
    const lowStockThreshold = data.settings.lowStockThreshold || 2;
    if (stockStatusFilter === 'in_stock') {
      targetInventory = targetInventory.filter(i => (i.qty || 0) > 0);
    } else if (stockStatusFilter === 'low_stock') {
      targetInventory = targetInventory.filter(i => (i.qty || 0) > 0 && (i.qty || 0) <= lowStockThreshold);
    } else if (stockStatusFilter === 'out_of_stock') {
      targetInventory = targetInventory.filter(i => (i.qty || 0) <= 0);
    }

    const activeSoldMap = getActiveSoldImeiMap({
      imeiRecords: data.imeiRecords || [],
      sales: data.sales || [],
      salesReturns: data.salesReturns || [],
    });
    const soldImeiSet = new Set<string>();
    activeSoldMap.forEach((_val, rawLow) => {
      const normKey = rawLow.replace(/[^0-9a-zA-Z]/g, '').toLowerCase() || rawLow;
      soldImeiSet.add(normKey);
      soldImeiSet.add(rawLow);
    });

    const getItemTotalCost = (i: InventoryItem): number => {
      if (i.variants && i.variants.length > 0) {
        const varQtySum = i.variants.reduce((s, v) => s + (Number(v.qty) || 0), 0);
        if (varQtySum > 0) {
          return i.variants.reduce((s, v) => {
            const c = v.costPrice !== '' && v.costPrice !== undefined && Number(v.costPrice) > 0 ? Number(v.costPrice) : Number(i.costPrice) || 0;
            return s + c * (Number(v.qty) || 0);
          }, 0);
        }
      }
      return (Number(i.costPrice) || 0) * (Number(i.qty) || 0);
    };

    const getItemTotalRetail = (i: InventoryItem): number => {
      if (i.variants && i.variants.length > 0) {
        const varQtySum = i.variants.reduce((s, v) => s + (Number(v.qty) || 0), 0);
        if (varQtySum > 0) {
          return i.variants.reduce((s, v) => {
            const p = v.salePrice !== '' && v.salePrice !== undefined && Number(v.salePrice) > 0 ? Number(v.salePrice) : Number(i.salePrice) || 0;
            return s + p * (Number(v.qty) || 0);
          }, 0);
        }
      }
      return (Number(i.salePrice) || 0) * (Number(i.qty) || 0);
    };

    const totalItemsCount = targetInventory.reduce((acc, i) => acc + (Number(i.qty) || 0), 0);
    const totalCostValue = targetInventory.reduce((acc, i) => acc + getItemTotalCost(i), 0);
    const totalRetailValue = targetInventory.reduce((acc, i) => acc + getItemTotalRetail(i), 0);
    const expectedMargin = totalRetailValue - totalCostValue;
    const marginPercent = totalCostValue > 0 ? ((expectedMargin / totalCostValue) * 100).toFixed(1) : '0';

    const inStockItems = targetInventory.filter(i => (i.qty || 0) > lowStockThreshold);
    const lowStockItems = targetInventory.filter(i => (i.qty || 0) > 0 && (i.qty || 0) <= lowStockThreshold);
    const outOfStockItems = targetInventory.filter(i => (i.qty || 0) <= 0);

    // Title & Scope Row (no category label printed)
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('INVENTORY STOCK REPORT', 14, yCursor);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    const filterDesc = `Filter Status: ${stockStatusFilter.toUpperCase()} | Total Products: ${targetInventory.length} | Total Units: ${totalItemsCount}`;
    doc.text(filterDesc, 14, yCursor + 4.5);
    yCursor += 8;

    // --- KPI SUMMARY CARDS (Hide Asset Cost / Retail Value / Margin when Salesman exports) ---
    const kpiCards = [
      {
        title: 'MODELS & TOTAL UNITS',
        val: `${targetInventory.length} Items • ${totalItemsCount} Pcs`,
        sub: `In Stock: ${totalItemsCount} Units`,
        color: [30, 58, 138], // Navy
        bg: [239, 246, 255],  // Blue 50
        border: [191, 219, 254],
      },
      ...(showFinancials
        ? [
            {
              title: 'TOTAL ASSET COST',
              val: `${currency} ${totalCostValue.toLocaleString()}`,
              sub: 'Shop Capital Invested',
              color: [15, 23, 42],  // Slate 900
              bg: [248, 250, 252],  // Slate 50
              border: [226, 232, 240],
            },
            {
              title: 'TOTAL RETAIL VALUE',
              val: `${currency} ${totalRetailValue.toLocaleString()}`,
              sub: 'Projected Gross Revenue',
              color: [14, 116, 144], // Cyan 700
              bg: [236, 254, 255],  // Cyan 50
              border: [165, 243, 252],
            },
            {
              title: 'PROJECTED MARGIN',
              val: `${currency} ${expectedMargin.toLocaleString()}`,
              sub: `Margin Ratio: +${marginPercent}%`,
              color: [16, 122, 60], // Green 700
              bg: [240, 253, 244],  // Green 50
              border: [187, 247, 208],
            },
          ]
        : []),
      {
        title: 'STOCK AUDIT ALERTS',
        val: `${inStockItems.length} OK | ${lowStockItems.length} Low`,
        sub: `${outOfStockItems.length} Out of Stock Items`,
        color: outOfStockItems.length > 0 ? [190, 18, 60] : [180, 83, 9],
        bg: [255, 241, 242],  // Rose 50
        border: [254, 205, 211],
      },
    ];

    const cardGap = 3.5;
    const totalAvailWidth = pageWidth - 28;
    const cardWidth = (totalAvailWidth - cardGap * (kpiCards.length - 1)) / kpiCards.length;
    const cardHeight = 18;

    kpiCards.forEach((c, idx) => {
      const x = 14 + idx * (cardWidth + cardGap);
      doc.setDrawColor(c.border[0], c.border[1], c.border[2]);
      doc.setFillColor(c.bg[0], c.bg[1], c.bg[2]);
      doc.roundedRect(x, yCursor, cardWidth, cardHeight, 1.8, 1.8, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(71, 85, 105);
      doc.text(c.title, x + 3.5, yCursor + 4.5);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(c.color[0], c.color[1], c.color[2]);
      doc.text(c.val, x + 3.5, yCursor + 10.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6);
      doc.setTextColor(100, 116, 139);
      doc.text(c.sub, x + 3.5, yCursor + 15);
    });

    yCursor += cardHeight + 5;

    // Build Clean Table Rows (Only Product Name, Quantity, IMEI, Cost Price [Admin only], Sale Price — No Category)
    const tableRows = targetInventory.map(item => {
      const uniqueImeis = extractUniqueImeis(item, soldImeiSet);
      let imeiDisplay = '-';
      if (uniqueImeis.length === 1) {
        imeiDisplay = uniqueImeis[0];
      } else if (uniqueImeis.length > 1) {
        imeiDisplay = uniqueImeis.map((im, iIdx) => `${iIdx + 1}) ${im}`).join('\n');
      }

      // Cost Price display (supports variant cost range)
      const variantCosts = (item.variants || [])
        .map(v => Number(v.costPrice))
        .filter(c => !isNaN(c) && c > 0);
      if (variantCosts.length === 0) variantCosts.push(Number(item.costPrice) || 0);
      const minCost = Math.min(...variantCosts);
      const maxCost = Math.max(...variantCosts);
      const costText =
        minCost === maxCost
          ? `${currency} ${minCost.toLocaleString()}`
          : `${currency} ${minCost.toLocaleString()} - ${maxCost.toLocaleString()}`;

      // Sale Price display (supports variant sale range)
      const variantSales = (item.variants || [])
        .map(v => Number(v.salePrice))
        .filter(p => !isNaN(p) && p > 0);
      if (variantSales.length === 0) variantSales.push(Number(item.salePrice) || 0);
      const minSale = Math.min(...variantSales);
      const maxSale = Math.max(...variantSales);
      const saleText =
        minSale === maxSale
          ? `${currency} ${minSale.toLocaleString()}`
          : `${currency} ${minSale.toLocaleString()} - ${maxSale.toLocaleString()}`;

      // Specifications (RAM/Storage & Color — no Category)
      const variantSpecsList = (item.variants || [])
        .map(v => [v.ram && v.storage ? `${v.ram}/${v.storage}` : (v.storage || v.ram || ''), v.color || ''].filter(Boolean).join(' • '))
        .filter(Boolean);
      const singleSpecs = [
        item.ram && item.storage ? `${item.ram}/${item.storage}` : (item.storage || item.ram || ''),
        item.color || '',
      ]
        .filter(Boolean)
        .join(' • ');
      const uniqueSpecs = Array.from(new Set([...variantSpecsList, ...(singleSpecs ? [singleSpecs] : [])])).filter(Boolean);
      const itemNameWithSpecs = uniqueSpecs.length > 0 ? `${item.name}\n[${uniqueSpecs.join(' | ')}]` : item.name;

      return showFinancials
        ? [
            itemNameWithSpecs,
            (item.qty || 0).toString(),
            imeiDisplay,
            costText,
            saleText,
          ]
        : [
            itemNameWithSpecs,
            (item.qty || 0).toString(),
            imeiDisplay,
            saleText,
          ];
    });

    const tableHead = showFinancials
      ? [['Product Name', 'Qty', 'IMEI', 'Cost Price', 'Sale Price']]
      : [['Product Name', 'Qty', 'IMEI', 'Sale Price']];

    const tableFoot = showFinancials
      ? [['TOTAL', `${totalItemsCount} Pcs`, `${targetInventory.length} Products`, '', '']]
      : [['TOTAL', `${totalItemsCount} Pcs`, `${targetInventory.length} Products`, '']];

    const columnStylesConfig: Record<number, any> = showFinancials
      ? {
          0: { cellWidth: 75, fontStyle: 'bold' },
          1: { cellWidth: 22, halign: 'center', fontStyle: 'bold' },
          2: { cellWidth: 100 },
          3: { cellWidth: 36, halign: 'right' },
          4: { cellWidth: 36, halign: 'right', fontStyle: 'bold' },
        }
      : {
          0: { cellWidth: 85, fontStyle: 'bold' },
          1: { cellWidth: 24, halign: 'center', fontStyle: 'bold' },
          2: { cellWidth: 118 },
          3: { cellWidth: 42, halign: 'right', fontStyle: 'bold' },
        };

    autoTable(doc, {
      startY: yCursor,
      head: tableHead,
      body: tableRows,
      theme: 'grid',
      headStyles: {
        fillColor: [15, 23, 42], // Deep Slate 900
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8,
        halign: 'left',
        cellPadding: 2.5,
      },
      styles: {
        fontSize: 7.5,
        cellPadding: 2.2,
        valign: 'middle',
        lineColor: [226, 232, 240],
        lineWidth: 0.15,
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252], // Slate 50
      },
      columnStyles: columnStylesConfig,
      foot: tableFoot,
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 8,
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
      },
    });

    // Signatures and Auditor Stamping
    let finalY = (doc as any).lastAutoTable ? (doc as any).lastAutoTable.finalY + 8 : yCursor + 20;
    if (finalY > pageHeight - 35) {
      doc.addPage();
      finalY = 25;
    }

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(14, finalY, 90, finalY);
    doc.line(pageWidth - 90, finalY, pageWidth - 14, finalY);

    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text('Inventory Auditor & Physical Count By', 14, finalY + 4.5);
    doc.text('Store Owner / Authorized Stamp & Sign', pageWidth - 14, finalY + 4.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text('FMZ Friends Mobile Zone • Computer Generated Certified Stock Record', 14, finalY + 9);

  } else if (tab === 'khata') {
    // 3. Khata Customer Credit Ledger Report
    const totalReceivables = data.khata.reduce((acc, k) => acc + (k.balance > 0 ? k.balance : 0), 0);
    const totalAdvance = data.khata.reduce((acc, k) => acc + (k.balance < 0 ? Math.abs(k.balance) : 0), 0);
    const customersWithBalance = data.khata.filter(k => k.balance > 0);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('CUSTOMER KHATA & RECEIVABLES STATEMENT', 14, yCursor);
    yCursor += 6;

    // KPI Summary Box
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, pageWidth - 28, 22, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('TOTAL RECEIVABLES (UDHARI)', 20, yCursor + 7);
    doc.text('CUSTOMERS WITH BALANCE', 90, yCursor + 7);
    doc.text('ADVANCE DEPOSITS', 150, yCursor + 7);

    doc.setFontSize(11);
    doc.setTextColor(225, 29, 72); // Rose
    doc.text(`${currency} ${totalReceivables.toLocaleString()}`, 20, yCursor + 15);
    doc.setTextColor(15, 23, 42);
    doc.text(`${customersWithBalance.length} of ${data.khata.length} accounts`, 90, yCursor + 15);
    doc.setTextColor(16, 185, 129);
    doc.text(`${currency} ${totalAdvance.toLocaleString()}`, 150, yCursor + 15);

    yCursor += 28;

    const tableRows = data.khata.map((cust, idx) => {
      const history = cust.history || [];
      const totalCredit = history.filter(h => h.type === 'credit').reduce((a, b) => a + b.amount, 0);
      const totalPaid = history.filter(h => h.type === 'payment').reduce((a, b) => a + b.amount, 0);
      const lastTx = history.length > 0 ? new Date(history[history.length - 1].date).toLocaleDateString() : 'N/A';
      const status = cust.balance > 0 ? 'DUE / PENDING' : cust.balance < 0 ? 'ADVANCE' : 'CLEAR (0)';

      return [
        (idx + 1).toString(),
        cust.name,
        cust.phone || 'N/A',
        cust.address || 'N/A',
        `${currency} ${totalCredit.toLocaleString()}`,
        `${currency} ${totalPaid.toLocaleString()}`,
        `${currency} ${cust.balance.toLocaleString()}`,
        lastTx,
        status,
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Customer Name', 'Phone', 'Address / Details', 'Total Credit', 'Total Paid', 'Current Balance', 'Last Tx', 'Status']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 7,
        cellPadding: 2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 32 },
        2: { cellWidth: 22 },
        3: { cellWidth: 30 },
        4: { cellWidth: 20, halign: 'right' },
        5: { cellWidth: 20, halign: 'right' },
        6: { cellWidth: 22, halign: 'right' },
        7: { cellWidth: 16 },
        8: { cellWidth: 18, halign: 'center' },
      },
      foot: [
        ['', 'TOTALS', `${data.khata.length} Customers`, '', '', '', `${currency} ${totalReceivables.toLocaleString()}`, '', '']
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });

  } else if (tab === 'expenses') {
    // 4. Expenses Breakdown Report
    const filteredExpenses = data.expenses.filter(e => {
      const eDate = new Date(e.date).getTime();
      return eDate >= start.getTime() && eDate <= end.getTime();
    });

    const totalExpense = filteredExpenses.reduce((acc, e) => acc + e.amount, 0);

    // Group by category
    const categoryTotals: Record<string, number> = {};
    filteredExpenses.forEach(e => {
      categoryTotals[e.category] = (categoryTotals[e.category] || 0) + e.amount;
    });

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('OPERATIONAL EXPENSES AUDIT REPORT', 14, yCursor);
    yCursor += 6;

    // KPI Summary Box
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, pageWidth - 28, 22, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('TOTAL EXPENSES FOR PERIOD', 20, yCursor + 7);
    doc.text('EXPENSE ENTRIES', 90, yCursor + 7);
    doc.text('PRIMARY EXPENSE CATEGORY', 150, yCursor + 7);

    // Find top category
    let topCat = 'None';
    let topAmt = 0;
    Object.entries(categoryTotals).forEach(([cat, amt]) => {
      if (amt > topAmt) {
        topAmt = amt;
        topCat = cat;
      }
    });

    doc.setFontSize(11);
    doc.setTextColor(225, 29, 72);
    doc.text(`${currency} ${totalExpense.toLocaleString()}`, 20, yCursor + 15);
    doc.setTextColor(15, 23, 42);
    doc.text(`${filteredExpenses.length} Records`, 90, yCursor + 15);
    doc.setTextColor(37, 99, 235);
    doc.text(`${topCat} (${currency} ${topAmt.toLocaleString()})`, 150, yCursor + 15);

    yCursor += 28;

    const tableRows = filteredExpenses.map((exp, idx) => {
      return [
        (idx + 1).toString(),
        new Date(exp.date).toLocaleDateString(),
        exp.category,
        exp.description,
        exp.paymentMethod || 'Cash',
        exp.image ? 'Receipt Attached' : 'No Receipt',
        `${currency} ${exp.amount.toLocaleString()}`,
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Date', 'Category', 'Description', 'Paid Via', 'Proof', 'Amount']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 7,
        cellPadding: 2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 25 },
        2: { cellWidth: 35 },
        3: { cellWidth: 55 },
        4: { cellWidth: 22 },
        5: { cellWidth: 22 },
        6: { cellWidth: 21, halign: 'right' },
      },
      foot: [
        ['', 'TOTAL EXPENSES', `${filteredExpenses.length} items`, '', '', '', `${currency} ${totalExpense.toLocaleString()}`]
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });

  } else if (tab === 'activity') {
    // 5. Activity Audit Log
    const filteredActivities = (data.activities || []).filter(a => {
      const aDate = new Date(a.timestamp).getTime();
      return aDate >= start.getTime() && aDate <= end.getTime();
    });

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('SYSTEM & STAFF ACTIVITY AUDIT LOG', 14, yCursor);
    yCursor += 6;

    // KPI Summary Box
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, pageWidth - 28, 22, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('TOTAL AUDIT LOG ENTRIES', 20, yCursor + 7);
    doc.text('FILTER RANGE', 100, yCursor + 7);

    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`${filteredActivities.length} Actions Logged`, 20, yCursor + 15);
    doc.setTextColor(37, 99, 235);
    doc.text(filterLabel, 100, yCursor + 15);

    yCursor += 28;

    const tableRows = filteredActivities.map((act, idx) => {
      return [
        (idx + 1).toString(),
        new Date(act.timestamp).toLocaleString(),
        act.category,
        act.title,
        act.details,
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Timestamp', 'Category', 'Action / Event', 'Audit Details']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 7,
        cellPadding: 2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 35 },
        2: { cellWidth: 25 },
        3: { cellWidth: 50 },
        4: { cellWidth: 70 },
      },
      foot: [
        ['', 'TOTAL LOGS', '', `${filteredActivities.length} Events`, '']
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });
  } else if (tab === 'dailyClosing') {
    // 6. Daily Closing Reconciliation History
    const filteredClosings = (data.dailyClosings || []).filter(c => {
      const cDate = new Date(c.date).getTime();
      return cDate >= start.getTime() && cDate <= end.getTime();
    });

    const totalCashSum = filteredClosings.reduce((sum, c) => sum + (c.totalCash || 0), 0);
    const totalOnlineSum = filteredClosings.reduce((sum, c) => sum + (c.totalOnline || 0), 0);
    const grandTotalSum = filteredClosings.reduce((sum, c) => sum + (c.grandTotal || 0), 0);
    const netDifference = filteredClosings.reduce((sum, c) => sum + (c.difference || 0), 0);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('DAILY CLOSING & CASH RECONCILIATION REPORT', 14, yCursor);
    yCursor += 6;

    // 4 KPI Summary Cards
    const cardWidth = (pageWidth - 28 - 9) / 4;
    const cardHeight = 20;

    // Card 1: Physical Cash
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, cardWidth, cardHeight, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('TOTAL PHYSICAL CASH', 17, yCursor + 6);
    doc.setFontSize(10);
    doc.setTextColor(5, 150, 105);
    doc.text(`${currency} ${totalCashSum.toLocaleString()}`, 17, yCursor + 14);

    // Card 2: Digital Accounts
    const card2X = 14 + cardWidth + 3;
    doc.roundedRect(card2X, yCursor, cardWidth, cardHeight, 2, 2, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('DIGITAL BALANCES', card2X + 3, yCursor + 6);
    doc.setFontSize(10);
    doc.setTextColor(37, 99, 235);
    doc.text(`${currency} ${totalOnlineSum.toLocaleString()}`, card2X + 3, yCursor + 14);

    // Card 3: Grand Total
    const card3X = card2X + cardWidth + 3;
    doc.roundedRect(card3X, yCursor, cardWidth, cardHeight, 2, 2, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('GRAND RECONCILED', card3X + 3, yCursor + 6);
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(`${currency} ${grandTotalSum.toLocaleString()}`, card3X + 3, yCursor + 14);

    // Card 4: Net Difference
    const card4X = card3X + cardWidth + 3;
    doc.roundedRect(card4X, yCursor, cardWidth, cardHeight, 2, 2, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('NET DIFFERENCE', card4X + 3, yCursor + 6);
    doc.setFontSize(10);
    if (netDifference === 0) {
      doc.setTextColor(5, 150, 105);
      doc.text('Balanced (0)', card4X + 3, yCursor + 14);
    } else if (netDifference > 0) {
      doc.setTextColor(37, 99, 235);
      doc.text(`+${currency} ${netDifference.toLocaleString()}`, card4X + 3, yCursor + 14);
    } else {
      doc.setTextColor(225, 29, 72);
      doc.text(`-${currency} ${Math.abs(netDifference).toLocaleString()}`, card4X + 3, yCursor + 14);
    }

    yCursor += 26;

    const tableRows = filteredClosings.map((c, idx) => {
      const diffStr =
        c.difference === undefined || c.difference === 0
          ? 'Matched'
          : c.difference > 0
          ? `+${currency} ${c.difference.toLocaleString()}`
          : `-${currency} ${Math.abs(c.difference).toLocaleString()}`;

      return [
        (idx + 1).toString(),
        `${c.date}\n${c.time || ''}`,
        c.closedBy || 'Cashier',
        `${currency} ${(c.totalCash || 0).toLocaleString()}`,
        `${currency} ${(c.totalOnline || 0).toLocaleString()}`,
        `${currency} ${(c.grandTotal || 0).toLocaleString()}`,
        diffStr,
        c.notes || '-',
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Date & Time', 'Staff', 'Physical Cash', 'Digital', 'Grand Total', 'Difference', 'Closing Notes']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 7,
        cellPadding: 2.2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 8 },
        1: { cellWidth: 24 },
        2: { cellWidth: 24 },
        3: { cellWidth: 26, halign: 'right' },
        4: { cellWidth: 24, halign: 'right' },
        5: { cellWidth: 28, halign: 'right', fontStyle: 'bold' },
        6: { cellWidth: 22, halign: 'center' },
        7: { cellWidth: 32 },
      },
      foot: [
        [
          '',
          'TOTALS',
          `${filteredClosings.length} Records`,
          `${currency} ${totalCashSum.toLocaleString()}`,
          `${currency} ${totalOnlineSum.toLocaleString()}`,
          `${currency} ${grandTotalSum.toLocaleString()}`,
          netDifference === 0 ? 'Matched' : `${currency} ${netDifference.toLocaleString()}`,
          '',
        ],
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });
  } else if (tab === 'purchases') {
    // 7. Supplier Purchases & Stock Inward Ledger Report
    const filteredPurchases = (data.supplierPurchases || []).filter(p => {
      const pDate = new Date(p.date).getTime();
      return pDate >= start.getTime() && pDate <= end.getTime();
    });

    const activePurchases = filteredPurchases.filter(p => p.status !== 'REVERSED');
    const totalPurchasesCost = activePurchases.reduce((sum, p) => sum + (p.totalAmount || 0), 0);
    const totalPaidSum = activePurchases.reduce((sum, p) => sum + (p.paidAmount || 0), 0);
    const totalBalanceDue = activePurchases.reduce((sum, p) => sum + (p.balanceDue || 0), 0);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('SUPPLIER PURCHASES & STOCK INWARD LEDGER REPORT', 14, yCursor);
    yCursor += 6;

    // KPI Summary Box
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, yCursor, pageWidth - 28, 22, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('TOTAL PURCHASES', 20, yCursor + 7);
    doc.text('TOTAL PAID OUTFLOW', 80, yCursor + 7);
    doc.text('PENDING SUPPLIER DUE', 140, yCursor + 7);
    doc.text('BILLS COUNT', pageWidth - 20, yCursor + 7, { align: 'right' });

    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`${currency} ${totalPurchasesCost.toLocaleString()}`, 20, yCursor + 15);
    doc.setTextColor(5, 150, 105);
    doc.text(`${currency} ${totalPaidSum.toLocaleString()}`, 80, yCursor + 15);
    doc.setTextColor(225, 29, 72);
    doc.text(`${currency} ${totalBalanceDue.toLocaleString()}`, 140, yCursor + 15);
    doc.setTextColor(37, 99, 235);
    doc.text(`${filteredPurchases.length} Inward Bills`, pageWidth - 20, yCursor + 15, { align: 'right' });

    yCursor += 28;

    const activeSoldPurchaseImeis = getActiveSoldImeiMap({
      imeiRecords: data.imeiRecords || [],
      sales: data.sales || [],
      salesReturns: data.salesReturns || [],
    });

    const tableRows = filteredPurchases.map((p, idx) => {
      const isReversed = p.status === 'REVERSED';
      const itemSummaries = (p.items || [])
        .map(i => {
          const specs = [i.ram, i.storage, i.color].filter(Boolean).join('/');
          const itemImeis = (i.imeis && i.imeis.length > 0 ? i.imeis : i.imei ? i.imei.split(',') : [])
            .map(s => s.trim())
            .filter(Boolean);
          let soldInLine = 0;
          const annotatedImeis = itemImeis.map(im => {
            if (activeSoldPurchaseImeis.has(im.toLowerCase())) {
              soldInLine++;
              return `${im} [SOLD]`;
            }
            return im;
          });
          const qtyLabel = soldInLine > 0 ? `x${i.qty}, ${soldInLine} Sold` : `x${i.qty}`;
          let line = `${i.name}${specs ? ` [${specs}]` : ''} (${qtyLabel} @ ${currency} ${i.costPrice.toLocaleString()})`;
          if (annotatedImeis.length > 0) line += `\nIMEI: ${annotatedImeis.join(', ')}`;
          return line;
        })
        .join('\n');

      return [
        (idx + 1).toString(),
        new Date(p.date).toLocaleDateString(),
        isReversed ? `[REV] ${p.billNo || '-'}` : (p.billNo || '-'),
        `${p.partyName}${p.partyPhone ? `\n${p.partyPhone}` : ''}`,
        itemSummaries || 'Direct Stock Inward',
        p.paymentMethod || 'Cash',
        `${currency} ${(p.totalAmount || 0).toLocaleString()}`,
        `${currency} ${(p.paidAmount || 0).toLocaleString()}`,
        isReversed ? 'REVERSED' : (p.balanceDue > 0 ? `${currency} ${p.balanceDue.toLocaleString()}` : 'Paid'),
      ];
    });

    autoTable(doc, {
      startY: yCursor,
      head: [['#', 'Date', 'Bill #', 'Vendor / Party', 'Inward Products & IMEIs', 'Method', 'Bill Total', 'Paid', 'Balance Due']],
      body: tableRows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      styles: {
        fontSize: 6.8,
        cellPadding: 2,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 7 },
        1: { cellWidth: 18 },
        2: { cellWidth: 20 },
        3: { cellWidth: 26 },
        4: { cellWidth: 50 },
        5: { cellWidth: 14 },
        6: { cellWidth: 18, halign: 'right' },
        7: { cellWidth: 17, halign: 'right' },
        8: { cellWidth: 17, halign: 'center' },
      },
      foot: [
        ['', 'TOTALS', `${filteredPurchases.length} Bills`, '', '', '', `${currency} ${totalPurchasesCost.toLocaleString()}`, `${currency} ${totalPaidSum.toLocaleString()}`, `${currency} ${totalBalanceDue.toLocaleString()}`]
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
    });

  } else if (tab === 'pnl') {
    // 8. Comprehensive Profit & Loss Statement
    const filteredSales = data.sales.filter(s => {
      if (s.status === 'CANCELLED') return false;
      const sDate = new Date(s.date).getTime();
      return sDate >= start.getTime() && sDate <= end.getTime();
    });
    const filteredReturns = (data.salesReturns || []).filter(r => {
      const rDate = new Date(r.returnDate).getTime();
      return rDate >= start.getTime() && rDate <= end.getTime();
    });
    const filteredExpenses = data.expenses.filter(e => {
      const eDate = new Date(e.date).getTime();
      return eDate >= start.getTime() && eDate <= end.getTime();
    });

    const grossSalesRev = filteredSales.reduce((sum, s) => sum + s.grandTotal, 0);
    const grossSalesCogs = filteredSales.reduce((sum, s) => sum + s.totalCost, 0);
    const returnsRefund = filteredReturns.reduce((sum, r) => sum + (Number(r.totalRefundAmount) || 0), 0);
    const returnsCostRev = filteredReturns.reduce((sum, r) => sum + (Number(r.totalCostReversed) || 0), 0);
    const totalRev = Math.max(0, grossSalesRev - returnsRefund);
    const totalCogs = Math.max(0, grossSalesCogs - returnsCostRev);
    const grossP = Math.max(0, totalRev - totalCogs);
    const totalExp = filteredExpenses.reduce((sum, e) => sum + e.amount, 0);
    const netP = grossP - totalExp;
    const margin = totalRev > 0 ? Math.round((netP / totalRev) * 100) : 0;

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('COMPREHENSIVE PROFIT & LOSS (P&L) STATEMENT', 14, yCursor);
    yCursor += 6;

    const pnlRows = [
      ['1. REVENUE', 'Net Sales Invoiced (Post-Returns)', `${filteredSales.length} Invoices`, `${currency} ${totalRev.toLocaleString()}`],
      ['2. COST OF GOODS', 'Net Inventory Cost of Sold Items (COGS)', 'Wholesale Cost', `-${currency} ${totalCogs.toLocaleString()}`],
      ['3. GROSS PROFIT', 'Gross Trading Margin (Revenue - COGS)', `${totalRev > 0 ? Math.round((grossP / totalRev) * 100) : 0}% Margin`, `${currency} ${grossP.toLocaleString()}`],
      ['4. OPERATING EXPENSES', 'Shop Rents, Salaries, Utilities & Miscellaneous', `${filteredExpenses.length} Expense Logs`, `-${currency} ${totalExp.toLocaleString()}`],
      ['5. NET PROFIT', 'Final Net Business Profit / Earnings', `${margin}% Net Return`, `${currency} ${netP.toLocaleString()}`],
    ];

    autoTable(doc, {
      startY: yCursor,
      head: [['Line Item', 'Description / Account Name', 'Volume / Margin', 'Total Amount']],
      body: pnlRows,
      theme: 'grid',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 8,
      },
      styles: {
        fontSize: 8,
        cellPadding: 3.5,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 40, fontStyle: 'bold' },
        1: { cellWidth: 75 },
        2: { cellWidth: 35 },
        3: { cellWidth: 35, halign: 'right', fontStyle: 'bold' },
      },
    });

  } else if (tab === 'top_products') {
    // 9. Top Selling Products Report
    const map: Record<string, { id: string; name: string; category: string; unitsSold: number; totalRevenue: number }> = {};
    data.sales.forEach(sale => {
      if (sale.status === 'CANCELLED' || sale.returnStatus === 'FULL') return;
      sale.items.forEach(item => {
        const netQty = Math.max(0, (Number(item.qty) || 0) - (Number(item.returnedQty) || 0));
        if (netQty <= 0) return;
        if (!map[item.id]) {
          map[item.id] = {
            id: item.id,
            name: item.name,
            category: item.category,
            unitsSold: 0,
            totalRevenue: 0,
          };
        }
        map[item.id].unitsSold += netQty;
        map[item.id].totalRevenue += item.salePrice * netQty;
      });
    });

    const topList = Object.values(map).sort((a, b) => b.unitsSold - a.unitsSold);

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('TOP SELLING INVENTORY PRODUCTS REPORT', 14, yCursor);
    yCursor += 6;

    const rows = topList.map((p, idx) => [
      `#${idx + 1}`,
      p.name,
      p.category,
      `${p.unitsSold} Units`,
      `${currency} ${p.totalRevenue.toLocaleString()}`,
    ]);

    autoTable(doc, {
      startY: yCursor,
      head: [['Rank', 'Product Name', 'Category', 'Units Sold', 'Revenue Generated']],
      body: rows,
      theme: 'striped',
      headStyles: {
        fillColor: [30, 58, 138],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 8,
      },
      styles: {
        fontSize: 7.5,
        cellPadding: 2.5,
      },
      columnStyles: {
        0: { cellWidth: 15 },
        1: { cellWidth: 80 },
        2: { cellWidth: 35 },
        3: { cellWidth: 25, halign: 'center' },
        4: { cellWidth: 30, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  // --- FOOTER SECTION (Page numbers & Branding) ---
  const pageCount = (doc.internal as any).getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const footerY = pageHeight - 8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, footerY - 3, pageWidth - 14, footerY - 3);

    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`FMZ Friends Mobile Zone  •  Official Certified Report  •  ${shopName}`, 14, footerY);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 14, footerY, { align: 'right' });
  }

  // Robust universal download trigger (Works smoothly in iframes and all browsers)
  const cleanShop = shopName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
  const fileName = `${cleanShop}_${tab}_detailed_report_${new Date().toISOString().substring(0, 10)}.pdf`;

  try {
    const pdfBlob = doc.output('blob');
    const blobUrl = URL.createObjectURL(pdfBlob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();

    setTimeout(() => {
      if (document.body.contains(link)) {
        document.body.removeChild(link);
      }
      URL.revokeObjectURL(blobUrl);
    }, 2000);
  } catch (err) {
    console.warn('Blob download fallback to direct doc.save:', err);
    doc.save(fileName);
  }
}

/**
 * Generates & downloads a single branded PDF bill for a Stock Inward / Supplier Purchase
 */
export async function generateSinglePurchasePdf(purchase: SupplierPurchase, data: AppData): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const shopName = data.settings.shopName || 'FMZ Friends Mobile Zone';
  const currency = data.settings.currency || 'Rs.';

  // Header Banner
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 34, 'F');
  doc.setFillColor(37, 99, 235);
  doc.rect(0, 34, pageWidth, 2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(shopName.toUpperCase(), 14, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  const subParts = [data.settings.address, data.settings.phone ? `Tel: ${data.settings.phone}` : ''].filter(Boolean);
  doc.text(subParts.join('  |  ') || 'Stock Inward Purchase Voucher', 14, 21);
  doc.text(`Printed: ${new Date().toLocaleString()}`, 14, 27);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(255, 255, 255);
  doc.text('STOCK INWARD BILL', pageWidth - 14, 14, { align: 'right' });
  doc.setFontSize(10);
  doc.setTextColor(147, 197, 253);
  doc.text(`#${purchase.billNo}`, pageWidth - 14, 21, { align: 'right' });

  let yCursor = 44;

  // Supplier & Bill Metadata Box
  const isReversed = purchase.status === 'REVERSED';
  const statusLabel = isReversed ? 'REVERSED' : (purchase.balanceDue || 0) <= 0 ? 'FULLY PAID' : 'PENDING DUE';

  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, yCursor, pageWidth - 28, 26, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('SUPPLIER / PARTY', 19, yCursor + 7);
  doc.text('PURCHASE DATE', 95, yCursor + 7);
  doc.text('PAYMENT METHOD', 135, yCursor + 7);
  doc.text('STATUS', pageWidth - 19, yCursor + 7, { align: 'right' });

  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(purchase.partyName || '-', 19, yCursor + 14);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text(purchase.partyPhone || 'No phone provided', 19, yCursor + 20);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(new Date(purchase.date).toLocaleDateString(), 95, yCursor + 14);
  doc.text(purchase.paymentMethod || 'Cash', 135, yCursor + 14);

  if (isReversed) {
    doc.setTextColor(225, 29, 72);
  } else if ((purchase.balanceDue || 0) <= 0) {
    doc.setTextColor(5, 150, 105);
  } else {
    doc.setTextColor(217, 119, 6);
  }
  doc.text(statusLabel, pageWidth - 19, yCursor + 14, { align: 'right' });

  yCursor += 34;

  const activeSoldSingleImeis = getActiveSoldImeiMap({
    imeiRecords: data.imeiRecords || [],
    sales: data.sales || [],
    salesReturns: data.salesReturns || [],
  });

  const itemRows = (purchase.items || []).map((item, idx) => {
    const specs = [item.ram, item.storage, item.color].filter(Boolean).join(' / ');
    const itemImeis = (item.imeis && item.imeis.length > 0 ? item.imeis : item.imei ? item.imei.split(',') : [])
      .map(s => s.trim())
      .filter(Boolean);
    let soldCount = 0;
    const annotatedImeis = itemImeis.map(im => {
      const soldInfo = activeSoldSingleImeis.get(im.toLowerCase());
      if (soldInfo) {
        soldCount++;
        return `${im} [SOLD${soldInfo.invoiceNo ? ` #${soldInfo.invoiceNo}` : ''}]`;
      }
      return im;
    });
    let desc = item.name;
    if (item.category) desc += `\nCategory: ${item.category}`;
    if (specs) desc += `  •  Specs: ${specs}`;
    if (annotatedImeis.length > 0) desc += `\nIMEI: ${annotatedImeis.join(', ')}`;
    if (item.barcode) desc += `\nBarcode: ${item.barcode}`;

    const qtyDisplay = soldCount > 0 ? `${item.qty || 0}\n(${soldCount} Sold)` : String(item.qty || 0);

    return [
      (idx + 1).toString(),
      desc,
      qtyDisplay,
      `${currency} ${(item.costPrice || 0).toLocaleString()}`,
      `${currency} ${((item.costPrice || 0) * (item.qty || 0)).toLocaleString()}`,
    ];
  });

  autoTable(doc, {
    startY: yCursor,
    head: [['#', 'Product Description, Specs & IMEIs', 'Qty', 'Unit Cost', 'Subtotal']],
    body: itemRows,
    theme: 'striped',
    headStyles: {
      fillColor: [30, 58, 138],
      textColor: 255,
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    styles: {
      fontSize: 8,
      cellPadding: 3,
      valign: 'middle',
    },
    columnStyles: {
      0: { cellWidth: 10 },
      1: { cellWidth: 98 },
      2: { cellWidth: 16, halign: 'center', fontStyle: 'bold' },
      3: { cellWidth: 28, halign: 'right' },
      4: { cellWidth: 30, halign: 'right', fontStyle: 'bold' },
    },
  });

  const afterTableY = ((doc as any).lastAutoTable?.finalY || yCursor + 30) + 8;
  const summaryWidth = 78;
  const summaryX = pageWidth - 14 - summaryWidth;

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(summaryX, afterTableY, summaryWidth, 28, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text('Grand Total:', summaryX + 4, afterTableY + 8);
  doc.setTextColor(15, 23, 42);
  doc.text(`${currency} ${(purchase.totalAmount || 0).toLocaleString()}`, summaryX + summaryWidth - 4, afterTableY + 8, { align: 'right' });

  doc.setTextColor(5, 150, 105);
  doc.text('Amount Paid:', summaryX + 4, afterTableY + 16);
  doc.text(`${currency} ${(purchase.paidAmount || 0).toLocaleString()}`, summaryX + summaryWidth - 4, afterTableY + 16, { align: 'right' });

  doc.setTextColor((purchase.balanceDue || 0) > 0 && !isReversed ? 225 : 71, (purchase.balanceDue || 0) > 0 && !isReversed ? 29 : 85, (purchase.balanceDue || 0) > 0 && !isReversed ? 72 : 105);
  doc.text('Balance Due:', summaryX + 4, afterTableY + 24);
  doc.text(
    isReversed ? 'REVERSED' : `${currency} ${(purchase.balanceDue || 0).toLocaleString()}`,
    summaryX + summaryWidth - 4,
    afterTableY + 24,
    { align: 'right' }
  );

  if (purchase.notes) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('Notes:', 14, afterTableY + 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(purchase.notes, 14, afterTableY + 12, { maxWidth: summaryX - 20 });
  }

  // Footer
  const pageCount = (doc.internal as any).getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const footerY = pageHeight - 8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, footerY - 3, pageWidth - 14, footerY - 3);
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`${shopName}  •  Stock Inward Purchase Bill #${purchase.billNo}`, 14, footerY);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 14, footerY, { align: 'right' });
  }

  const safeBill = (purchase.billNo || purchase.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `inward_bill_${safeBill}.pdf`;
  try {
    const pdfBlob = doc.output('blob');
    const blobUrl = URL.createObjectURL(pdfBlob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (document.body.contains(link)) document.body.removeChild(link);
      URL.revokeObjectURL(blobUrl);
    }, 2000);
  } catch {
    doc.save(fileName);
  }
}
