import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AppData, SaleRecord } from '../types';
import {
  TrendingUp,
  Package,
  BookOpen,
  PieChart,
  Printer,
  Calendar,
  Layers,
  Receipt,
  Share2,
  X,
  AlertTriangle,
  ArrowUpRight,
  ArrowLeft,
  Search,
  ShoppingBag,
  Calculator,
  RotateCcw,
  Edit,
  Trash2,
  Store,
  Users,
  BarChart3,
} from 'lucide-react';
import { useToast } from './Toast';
import { getEffectiveSaleFigures } from '../utils/profitCalculator';
import { getInventoryItemValuation } from '../utils/inventoryValuation';
import { RolePermissions } from '../types';
import { openWhatsAppUrl } from '../utils/whatsappInvoice';

interface ReportsTabProps {
  data: AppData;
  permissions?: RolePermissions;
  onViewReceipt: (sale: SaleRecord) => void;
  onOpenSalesReturn?: (sale?: SaleRecord | null) => void;
  onEditSale?: (sale: SaleRecord) => void;
  onDeleteSale?: (invNo: string, permanent?: boolean, reason?: string) => void;
}

export type ReportType =
  | 'sales'
  | 'expenses'
  | 'inventory'
  | 'khata'
  | 'pnl'
  | 'closings'
  | 'purchases'
  | 'returns'
  | 'top_products'
  | 'wholesale';

export type DateFilterMode = 'all' | 'today' | 'week' | 'month' | '6month' | 'year' | 'custom';

const DATE_FILTER_OPTIONS: { id: DateFilterMode; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: '6month', label: '6 Months' },
  { id: 'year', label: 'Year' },
  { id: 'custom', label: 'Custom' },
  { id: 'all', label: 'All Time' },
];

const ReportsTabComponent: React.FC<ReportsTabProps> = ({
  data,
  permissions,
  onViewReceipt,
  onOpenSalesReturn,
  onEditSale,
  onDeleteSale,
}) => {
  const { showToast } = useToast();
  const currency = data.settings.currency;
  const shopName = data.settings.shopName;
  const isAdminRole = (data.currentRole || 'admin') === 'admin';
  const canViewFinancials = permissions?.canViewCostAndProfit ?? isAdminRole;
  const canEditSalePerm = permissions
    ? (permissions.canEditCompletedSale ?? permissions.canCreateSale)
    : true;
  const canDeleteSalePerm = permissions?.canDeleteSale ?? isAdminRole;
  const canReturnPerm = permissions?.canProcessReturns ?? true;
  const canExportReports = permissions?.canExportReports ?? true;
  const canPrintOrShareInvoicePerm = permissions?.canPrintOrShareInvoice ?? true;

  const [activeReportModal, setActiveReportModal] = useState<ReportType | null>(null);
  const [reportSearch, setReportSearch] = useState('');
  const [deleteSaleModal, setDeleteSaleModal] = useState<SaleRecord | null>(null);
  const [deleteMode, setDeleteMode] = useState<'cancel' | 'permanent'>('cancel');
  const [cancelReason, setCancelReason] = useState('Customer request / cancelled');

  // Universal Date Range Filter State
  const [dateFilterMode, setDateFilterMode] = useState<DateFilterMode>('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');

  useEffect(() => {
    if (!deleteSaleModal && !activeReportModal) return;
    const handleHardwareBack = (e: Event) => {
      if (deleteSaleModal) {
        e.preventDefault();
        setDeleteSaleModal(null);
      } else if (activeReportModal) {
        e.preventDefault();
        setActiveReportModal(null);
      }
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [deleteSaleModal, activeReportModal]);

  const activeFilterLabel = useMemo(() => {
    if (dateFilterMode === 'today') return 'Today';
    if (dateFilterMode === 'week') return 'Last 7 Days';
    if (dateFilterMode === 'month') return 'This Month';
    if (dateFilterMode === '6month') return 'Last 6 Months';
    if (dateFilterMode === 'year') return 'This Year';
    if (dateFilterMode === 'custom') {
      if (customStartDate || customEndDate) {
        return `${customStartDate || 'Start'} → ${customEndDate || 'Today'}`;
      }
      return 'Custom Range';
    }
    return 'All Time';
  }, [dateFilterMode, customStartDate, customEndDate]);

  // Date In Range Checker
  const isDateInRange = (dateStr?: string) => {
    if (!dateStr || dateFilterMode === 'all') return true;
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return true;
    const now = new Date();

    if (dateFilterMode === 'today') {
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      return d >= todayStart && d <= todayEnd;
    }
    if (dateFilterMode === 'week') {
      const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      return d >= weekStart;
    }
    if (dateFilterMode === 'month') {
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
      return d >= monthStart;
    }
    if (dateFilterMode === '6month') {
      const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
      return d >= sixMonthsAgo;
    }
    if (dateFilterMode === 'year') {
      const yearStart = new Date(now.getFullYear(), 0, 1, 0, 0, 0);
      return d >= yearStart;
    }
    if (dateFilterMode === 'custom') {
      if (!customStartDate && !customEndDate) return true;
      if (customStartDate) {
        const parts = customStartDate.split('-').map(Number);
        const start = parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0) : new Date(customStartDate);
        start.setHours(0, 0, 0, 0);
        if (d < start) return false;
      }
      if (customEndDate) {
        const parts = customEndDate.split('-').map(Number);
        const end = parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999) : new Date(customEndDate);
        end.setHours(23, 59, 59, 999);
        if (d > end) return false;
      }
      return true;
    }
    return true;
  };

  // Filtered Core Collections
  const filteredSales = useMemo(() => {
    return data.sales.filter(s => s.status !== 'CANCELLED' && isDateInRange(s.date));
  }, [data.sales, dateFilterMode, customStartDate, customEndDate]);

  const auditTableSales = useMemo(() => {
    return [...data.sales].filter(s => isDateInRange(s.date)).reverse().slice(0, 20);
  }, [data.sales, dateFilterMode, customStartDate, customEndDate]);

  const filteredExpenses = useMemo(() => {
    return data.expenses.filter(e => isDateInRange(e.date));
  }, [data.expenses, dateFilterMode, customStartDate, customEndDate]);

  const filteredReturns = useMemo(() => {
    return (data.salesReturns || []).filter(r => isDateInRange(r.returnDate));
  }, [data.salesReturns, dateFilterMode, customStartDate, customEndDate]);

  const filteredPurchases = useMemo(() => {
    return (data.purchasesLedger || []).filter(p => isDateInRange(p.date));
  }, [data.purchasesLedger, dateFilterMode, customStartDate, customEndDate]);

  const filteredClosings = useMemo(() => {
    return (data.dailyClosings || []).filter(c => isDateInRange(c.date || c.createdAt));
  }, [data.dailyClosings, dateFilterMode, customStartDate, customEndDate]);

  // 1. Sales & Returns Calculations
  const totalSalesRevenue = useMemo(() => {
    return filteredSales.reduce((acc, s) => acc + s.grandTotal, 0);
  }, [filteredSales]);

  const totalCOGS = useMemo(() => {
    return filteredSales.reduce((acc, s) => acc + s.totalCost, 0);
  }, [filteredSales]);

  const totalRefundsAmount = useMemo(() => {
    return filteredReturns.reduce((acc, r) => acc + (r.totalRefundAmount || 0), 0);
  }, [filteredReturns]);

  const totalCostReversed = useMemo(() => {
    return filteredReturns.reduce((acc, r) => acc + (r.totalCostReversed || 0), 0);
  }, [filteredReturns]);

  const netSalesRevenue = Math.max(0, totalSalesRevenue - totalRefundsAmount);
  const netCOGS = Math.max(0, totalCOGS - totalCostReversed);
  const grossProfit = Math.max(0, netSalesRevenue - netCOGS);

  // 2. Expense Calculations
  const totalExpenses = useMemo(() => {
    return filteredExpenses.reduce((acc, e) => acc + e.amount, 0);
  }, [filteredExpenses]);

  const netProfit = grossProfit - totalExpenses;
  const netMarginPercent = netSalesRevenue > 0 ? Math.round((netProfit / netSalesRevenue) * 100) : 0;

  // 3. Stock Calculations (active non-archived, variant-weighted)
  const stockValuationCost = useMemo(() => {
    return (data.inventory || []).reduce((acc, i) => acc + getInventoryItemValuation(i).costValue, 0);
  }, [data.inventory]);

  const stockValuationRetail = useMemo(() => {
    return (data.inventory || []).reduce((acc, i) => acc + getInventoryItemValuation(i).retailValue, 0);
  }, [data.inventory]);

  const totalStockUnits = useMemo(() => {
    return (data.inventory || []).reduce(
      (acc, i) => (i.status === 'ARCHIVED' ? acc : acc + Math.max(0, Number(i.qty) || 0)),
      0
    );
  }, [data.inventory]);

  // 4. Khata Receivables Calculations
  const totalUdhar = useMemo(() => {
    return data.khata.reduce((acc, k) => acc + k.balance, 0);
  }, [data.khata]);

  const debtorCustomersCount = data.khata.filter(k => k.balance > 0).length;

  // 5. Purchases Total
  const totalPurchasesAmount = useMemo(() => {
    return filteredPurchases.reduce((acc, p) => acc + p.total, 0);
  }, [filteredPurchases]);

  // 6. Closings Total
  const closingsHistory = filteredClosings;
  const latestClosing = closingsHistory.length > 0 ? closingsHistory[0] : null;

  // 7. Top Selling Products (net of returned quantities)
  const topSellingList = useMemo(() => {
    const map: Record<string, { id: string; name: string; category: string; unitsSold: number; totalRevenue: number }> = {};
    filteredSales.forEach(sale => {
      if (sale.returnStatus === 'FULL') return;
      sale.items.forEach(item => {
        const netItemQty = Math.max(0, (Number(item.qty) || 0) - (Number(item.returnedQty) || 0));
        if (netItemQty <= 0) return;
        if (!map[item.id]) {
          map[item.id] = {
            id: item.id,
            name: item.name,
            category: item.category,
            unitsSold: 0,
            totalRevenue: 0,
          };
        }
        map[item.id].unitsSold += netItemQty;
        map[item.id].totalRevenue += item.salePrice * netItemQty;
      });
    });

    return Object.values(map).sort((a, b) => b.unitsSold - a.unitsSold);
  }, [filteredSales]);

  // 8. Wholesale Specific Calculations (post-returns)
  const wholesaleSales = useMemo(() => {
    return filteredSales.filter(
      s => s.saleMode === 'wholesale' || s.items.some(i => i.isWholesale || (i.wholesalePrice && i.wholesalePrice > 0))
    );
  }, [filteredSales]);

  const totalWholesaleRevenue = useMemo(() => {
    return wholesaleSales.reduce((acc, s) => acc + getEffectiveSaleFigures(s).revenue, 0);
  }, [wholesaleSales]);

  const totalWholesaleCost = useMemo(() => {
    return wholesaleSales.reduce((acc, s) => acc + getEffectiveSaleFigures(s).cost, 0);
  }, [wholesaleSales]);

  const totalWholesaleProfit = Math.max(0, totalWholesaleRevenue - totalWholesaleCost);

  const totalWholesaleDiscountsGiven = useMemo(() => {
    return wholesaleSales.reduce((acc, s) => {
      const eff = getEffectiveSaleFigures(s);
      return eff.isFullReturn ? acc : acc + (s.wholesaleSavings || 0) + (s.discount || 0);
    }, 0);
  }, [wholesaleSales]);

  const totalWholesaleUnits = useMemo(() => {
    return wholesaleSales.reduce(
      (acc, s) =>
        acc +
        (s.returnStatus === 'FULL'
          ? 0
          : s.items.reduce((sum, item) => sum + Math.max(0, (item.qty || 0) - (item.returnedQty || 0)), 0)),
      0
    );
  }, [wholesaleSales]);

  // Breakdown per Retailer (post-returns)
  const retailerStats = useMemo(() => {
    const map: Record<
      string,
      {
        name: string;
        shopName: string;
        city: string;
        phone: string;
        invoicesCount: number;
        totalPurchased: number;
        totalCost: number;
        totalProfit: number;
        totalDiscounts: number;
      }
    > = {};

    wholesaleSales.forEach(sale => {
      const eff = getEffectiveSaleFigures(sale);
      const key = (sale.custName || sale.retailerShopName || 'Walk-in Retailer').toLowerCase().trim();
      if (!map[key]) {
        map[key] = {
          name: sale.custName || 'Retailer',
          shopName: sale.retailerShopName || '-',
          city: sale.retailerCity || '-',
          phone: sale.custPhone || '-',
          invoicesCount: 0,
          totalPurchased: 0,
          totalCost: 0,
          totalProfit: 0,
          totalDiscounts: 0,
        };
      }
      map[key].invoicesCount += 1;
      map[key].totalPurchased += eff.revenue;
      map[key].totalCost += eff.cost;
      map[key].totalProfit += eff.profit;
      if (!eff.isFullReturn) {
        map[key].totalDiscounts += (sale.wholesaleSavings || 0) + (sale.discount || 0);
      }
    });

    return Object.values(map).sort((a, b) => b.totalPurchased - a.totalPurchased);
  }, [wholesaleSales]);

  const openReport = (type: ReportType) => {
    if (type === 'pnl' && !canViewFinancials) {
      showToast('Restricted: Net Profit P&L Statement is currently restricted', 'warning');
      return;
    }
    setReportSearch('');
    setActiveReportModal(type);
  };

  // Handle PDF Print of Active Report
  const handlePrintCurrentReport = () => {
    window.print();
  };

  // Handle WhatsApp Share of Active Report
  const handleShareWhatsAppReport = (type: ReportType) => {
    const lines: string[] = [];
    const dateStr = new Date().toLocaleDateString();

    const filterText =
      dateFilterMode === 'today'
        ? 'Aaj (Today)'
        : dateFilterMode === 'week'
        ? 'Is Hafte (This Week)'
        : dateFilterMode === 'month'
        ? 'Is Mahine (This Month)'
        : dateFilterMode === '6month'
        ? 'Last 6 Months'
        : dateFilterMode === 'year'
        ? 'This Year'
        : dateFilterMode === 'custom'
        ? `Custom (${customStartDate || 'Start'} to ${customEndDate || 'End'})`
        : 'All Time';

    lines.push(`📊 *${shopName.toUpperCase()} - BUSINESS REPORT*`);
    lines.push(`📅 *Date:* ${dateStr}`);
    lines.push(`⏳ *Filter:* ${filterText}`);
    lines.push(`----------------------------------------`);

    if (type === 'wholesale') {
      lines.push(`🏢 *WHOLESALE & RETAILER B2B REPORT*`);
      lines.push(`• Wholesale Invoices: ${wholesaleSales.length}`);
      lines.push(`• Wholesale Revenue: ${currency} ${totalWholesaleRevenue.toLocaleString()}`);
      lines.push(`• Wholesale Cost (COGS): ${currency} ${totalWholesaleCost.toLocaleString()}`);
      lines.push(`• Wholesale Net Profit/Loss: ${currency} ${totalWholesaleProfit.toLocaleString()}`);
      lines.push(`• Total Discounts/Savings Given: ${currency} ${totalWholesaleDiscountsGiven.toLocaleString()}`);
      lines.push(`• Units Sold: ${totalWholesaleUnits}`);
      if (retailerStats.length > 0) {
        lines.push(`\n*TOP RETAILERS BREAKDOWN:*`);
        retailerStats.slice(0, 5).forEach((r, idx) => {
          lines.push(
            `${idx + 1}. ${r.name} (${r.shopName !== '-' ? r.shopName : r.city}) - Total: ${currency} ${r.totalPurchased.toLocaleString()} | Profit: ${currency} ${r.totalProfit.toLocaleString()} | Discount: ${currency} ${r.totalDiscounts.toLocaleString()}`
          );
        });
      }
    } else if (type === 'sales') {
      lines.push(`🛒 *SALES & REVENUE REPORT*`);
      lines.push(`• Total Invoices: ${filteredSales.length}`);
      lines.push(`• Gross Revenue: ${currency} ${totalSalesRevenue.toLocaleString()}`);
      lines.push(`• Cost of Goods: ${currency} ${totalCOGS.toLocaleString()}`);
      lines.push(`• Net Profit: ${currency} ${netProfit.toLocaleString()} (${netMarginPercent}%)`);
    } else if (type === 'expenses') {
      lines.push(`🧾 *DAILY EXPENSES REPORT*`);
      lines.push(`• Total Expenses: ${currency} ${totalExpenses.toLocaleString()}`);
      lines.push(`• Total Entries: ${filteredExpenses.length}`);
    } else if (type === 'inventory') {
      lines.push(`📦 *INVENTORY & STOCK VALUATION REPORT*`);
      lines.push(`• Total Products: ${data.inventory.length}`);
      lines.push(`• Total Stock Units: ${totalStockUnits}`);
      lines.push(`• Inventory Value (Cost): ${currency} ${stockValuationCost.toLocaleString()}`);
      lines.push(`• Expected Retail Value: ${currency} ${stockValuationRetail.toLocaleString()}`);
    } else if (type === 'khata') {
      lines.push(`📒 *CUSTOMER CREDIT / KHATA REPORT*`);
      lines.push(`• Total Outstanding Due: ${currency} ${totalUdhar.toLocaleString()}`);
      lines.push(`• Customers with Balance: ${debtorCustomersCount}`);
    } else if (type === 'pnl') {
      lines.push(`📈 *PROFIT & LOSS STATEMENT*`);
      lines.push(`• Gross Revenue: ${currency} ${totalSalesRevenue.toLocaleString()}`);
      lines.push(`• Cost of Goods Sold: ${currency} ${totalCOGS.toLocaleString()}`);
      lines.push(`• Gross Profit: ${currency} ${grossProfit.toLocaleString()}`);
      lines.push(`• Total Expenses: ${currency} ${totalExpenses.toLocaleString()}`);
      lines.push(`• Net Business Profit: ${currency} ${netProfit.toLocaleString()} (${netMarginPercent}%)`);
    } else if (type === 'closings') {
      lines.push(`🧮 *DAILY CLOSING REPORT*`);
      lines.push(`• Total Closing Records: ${closingsHistory.length}`);
      if (latestClosing) {
        lines.push(`• Last Closing (${latestClosing.date}): ${currency} ${latestClosing.grandTotal.toLocaleString()}`);
        lines.push(`• Physical Cash: ${currency} ${latestClosing.totalCash.toLocaleString()}`);
        lines.push(`• Digital Balances: ${currency} ${latestClosing.totalOnline.toLocaleString()}`);
      }
    } else if (type === 'purchases') {
      lines.push(`📥 *PURCHASES / STOCK ACQUISITION REPORT*`);
      lines.push(`• Total Purchase Cost: ${currency} ${totalPurchasesAmount.toLocaleString()}`);
      lines.push(`• Purchase Records: ${filteredPurchases.length}`);
    } else if (type === 'top_products') {
      lines.push(`🏆 *TOP SELLING PRODUCTS REPORT*`);
      topSellingList.slice(0, 5).forEach((p, idx) => {
        lines.push(`${idx + 1}. ${p.name} - ${p.unitsSold} units (${currency} ${p.totalRevenue.toLocaleString()})`);
      });
    } else if (type === 'returns') {
      lines.push(`🔄 *SALES RETURNS & REFUNDS REPORT*`);
      lines.push(`• Return Records: ${filteredReturns.length}`);
      lines.push(`• Total Refunds Paid: ${currency} ${totalRefundsAmount.toLocaleString()}`);
    }

    lines.push(`----------------------------------------`);
    lines.push(`\nCreated by HAMMAD RAZA DEVELOPMENT`);

    const encoded = encodeURIComponent(lines.join('\n'));
    openWhatsAppUrl(`https://api.whatsapp.com/send?text=${encoded}`);
  };

  const reportModules: {
    id: ReportType;
    title: string;
    subtitle: string;
    metric: string;
    icon: React.ReactNode;
    iconBg: string;
    accentText: string;
    hoverBorder: string;
  }[] = [
    {
      id: 'wholesale',
      title: 'Wholesale B2B',
      subtitle: 'Retailer volume & discounts',
      metric: `${wholesaleSales.length} Invoices`,
      icon: <Store className="w-4 h-4" />,
      iconBg: 'bg-purple-50 text-purple-600',
      accentText: 'text-purple-600',
      hoverBorder: 'hover:border-purple-400',
    },
    {
      id: 'sales',
      title: 'Sales Ledger',
      subtitle: 'Itemized invoices & revenue',
      metric: `${filteredSales.length} Invoices`,
      icon: <ShoppingBag className="w-4 h-4" />,
      iconBg: 'bg-blue-50 text-blue-600',
      accentText: 'text-blue-600',
      hoverBorder: 'hover:border-blue-400',
    },
    {
      id: 'pnl',
      title: 'Profit & Loss',
      subtitle: 'COGS, gross & net margin',
      metric: !canViewFinancials ? 'Restricted' : `${netMarginPercent}% Margin`,
      icon: <TrendingUp className="w-4 h-4" />,
      iconBg: 'bg-emerald-50 text-emerald-600',
      accentText: 'text-emerald-600',
      hoverBorder: 'hover:border-emerald-400',
    },
    {
      id: 'expenses',
      title: 'Daily Expenses',
      subtitle: 'Spend log by category',
      metric: `${filteredExpenses.length} Entries`,
      icon: <Receipt className="w-4 h-4" />,
      iconBg: 'bg-rose-50 text-rose-600',
      accentText: 'text-rose-600',
      hoverBorder: 'hover:border-rose-400',
    },
    {
      id: 'inventory',
      title: 'Inventory Value',
      subtitle: 'Stock cost vs retail value',
      metric: `${totalStockUnits.toLocaleString()} Units`,
      icon: <Package className="w-4 h-4" />,
      iconBg: 'bg-indigo-50 text-indigo-600',
      accentText: 'text-indigo-600',
      hoverBorder: 'hover:border-indigo-400',
    },
    {
      id: 'khata',
      title: 'Customer Khata',
      subtitle: 'Pending credit receivables',
      metric: `${debtorCustomersCount} Accounts`,
      icon: <BookOpen className="w-4 h-4" />,
      iconBg: 'bg-purple-50 text-purple-600',
      accentText: 'text-purple-600',
      hoverBorder: 'hover:border-purple-400',
    },
    {
      id: 'closings',
      title: 'Daily Closings',
      subtitle: 'Drawer cash & digital sync',
      metric: `${closingsHistory.length} Records`,
      icon: <Calculator className="w-4 h-4" />,
      iconBg: 'bg-teal-50 text-teal-600',
      accentText: 'text-teal-600',
      hoverBorder: 'hover:border-teal-400',
    },
    {
      id: 'purchases',
      title: 'Stock Inward',
      subtitle: 'Supplier bills & stock cost',
      metric: `${filteredPurchases.length} Records`,
      icon: <Layers className="w-4 h-4" />,
      iconBg: 'bg-amber-50 text-amber-600',
      accentText: 'text-amber-600',
      hoverBorder: 'hover:border-amber-400',
    },
    {
      id: 'top_products',
      title: 'Top Products',
      subtitle: 'Fastest selling devices',
      metric: `${topSellingList.length} Models`,
      icon: <BarChart3 className="w-4 h-4" />,
      iconBg: 'bg-orange-50 text-orange-600',
      accentText: 'text-orange-600',
      hoverBorder: 'hover:border-orange-400',
    },
    {
      id: 'returns',
      title: 'Returns & Refunds',
      subtitle: 'Restored IMEIs & refunds',
      metric: `${filteredReturns.length} Returns`,
      icon: <RotateCcw className="w-4 h-4" />,
      iconBg: 'bg-amber-50 text-amber-600',
      accentText: 'text-amber-600',
      hoverBorder: 'hover:border-amber-400',
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-5 animate-liquid-in">
      {/* EXECUTIVE FINANCIAL HEADER + INTEGRATED PERIOD FILTER */}
      <div className="animate-card-in ios-liquid-surface rounded-2xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <PieChart className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                  Business Reports
                </h2>
                <span className="text-[11px] font-semibold text-slate-400 truncate">
                  · {activeFilterLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 truncate">
                {shopName} financial statements, wholesale margins &amp; invoice audit
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openReport('sales')}
              className="h-8.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Export Statement</span>
            </button>
          </div>
        </div>

        {/* Period Filter Strip */}
        <div className="pt-2.5 border-t border-slate-200/60 flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div className="no-scrollbar flex items-center gap-1 ios-liquid-chip p-1 rounded-xl overflow-x-auto max-w-full">
            {DATE_FILTER_OPTIONS.map(opt => {
              const isActive = dateFilterMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDateFilterMode(opt.id)}
                  className={`px-2.5 py-1 rounded-lg font-bold text-[11px] transition cursor-pointer shrink-0 whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 tabular-nums shrink-0">
            <Calendar className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>
              <strong className="text-slate-800">{filteredSales.length}</strong> sales ·{' '}
              <strong className="text-slate-800">{filteredExpenses.length}</strong> expenses ·{' '}
              <strong className="text-slate-800">{filteredReturns.length}</strong> returns
            </span>
          </div>
        </div>

        {dateFilterMode === 'custom' && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs animate-scale-in">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-slate-500 text-[11px]">From</span>
              <input
                type="date"
                value={customStartDate}
                onChange={e => setCustomStartDate(e.target.value)}
                className="compact-mobile-input bg-slate-50 border border-slate-200 text-slate-900 rounded-lg px-2.5 h-8 text-[11px] font-semibold outline-none focus:border-blue-600 cursor-pointer"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-slate-500 text-[11px]">To</span>
              <input
                type="date"
                value={customEndDate}
                onChange={e => setCustomEndDate(e.target.value)}
                className="compact-mobile-input bg-slate-50 border border-slate-200 text-slate-900 rounded-lg px-2.5 h-8 text-[11px] font-semibold outline-none focus:border-blue-600 cursor-pointer"
              />
            </div>
            {(customStartDate || customEndDate) && (
              <button
                type="button"
                onClick={() => {
                  setCustomStartDate('');
                  setCustomEndDate('');
                }}
                className="text-[11px] text-rose-600 hover:underline font-bold cursor-pointer px-1"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>

      {/* 5-METRIC FINANCIAL KPI STRIP */}
      <div className="animate-card-in animate-stagger-1 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
        {/* Sales Revenue */}
        <button
          type="button"
          onClick={() => openReport('sales')}
          className="text-left ios-liquid-tile rounded-2xl p-3 sm:p-3.5 hover:!border-blue-400 cursor-pointer flex flex-col justify-between group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
              Sales Revenue
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 transition shrink-0" />
          </div>
          <p className="text-base sm:text-xl font-extrabold text-slate-900 tabular-nums mt-1.5 truncate">
            {currency} {totalSalesRevenue.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
            {filteredSales.length} invoices
          </p>
        </button>

        {/* Wholesale B2B */}
        <button
          type="button"
          onClick={() => openReport('wholesale')}
          className="text-left ios-liquid-tile rounded-2xl p-3 sm:p-3.5 hover:!border-purple-400 cursor-pointer flex flex-col justify-between group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[10px] font-bold uppercase tracking-wider text-purple-600 truncate">
              Wholesale B2B
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-purple-600 transition shrink-0" />
          </div>
          <p className="text-base sm:text-xl font-extrabold text-purple-700 tabular-nums mt-1.5 truncate">
            {currency} {totalWholesaleRevenue.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
            {wholesaleSales.length} bills · {totalWholesaleUnits} pcs
          </p>
        </button>

        {/* Net Profit */}
        <button
          type="button"
          onClick={() => openReport('pnl')}
          className="text-left ios-liquid-tile rounded-2xl p-3 sm:p-3.5 hover:!border-emerald-400 cursor-pointer flex flex-col justify-between group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
              Net Profit
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-600 transition shrink-0" />
          </div>
          {!canViewFinancials ? (
            <>
              <p className="text-sm font-bold text-slate-400 mt-1.5">Restricted</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Cost &amp; profit hidden</p>
            </>
          ) : (
            <>
              <p
                className={`text-base sm:text-xl font-extrabold tabular-nums mt-1.5 truncate ${
                  netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {currency} {netProfit.toLocaleString()}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
                {netMarginPercent}% net margin
              </p>
            </>
          )}
        </button>

        {/* Expenses */}
        <button
          type="button"
          onClick={() => openReport('expenses')}
          className="text-left ios-liquid-tile rounded-2xl p-3 sm:p-3.5 hover:!border-rose-400 cursor-pointer flex flex-col justify-between group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
              Expenses
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-rose-600 transition shrink-0" />
          </div>
          <p className="text-base sm:text-xl font-extrabold text-rose-600 tabular-nums mt-1.5 truncate">
            {currency} {totalExpenses.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
            {filteredExpenses.length} entries
          </p>
        </button>

        {/* Stock Value */}
        <button
          type="button"
          onClick={() => openReport('inventory')}
          className="col-span-2 sm:col-span-1 text-left ios-liquid-tile rounded-2xl p-3 sm:p-3.5 hover:!border-indigo-400 cursor-pointer flex flex-col justify-between group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
              Stock Value
            </span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 transition shrink-0" />
          </div>
          <p className="text-base sm:text-xl font-extrabold text-slate-900 tabular-nums mt-1.5 truncate">
            {canViewFinancials ? `${currency} ${stockValuationCost.toLocaleString()}` : `${currency} ••••`}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
            {totalStockUnits.toLocaleString()} units on hand
          </p>
        </button>
      </div>

      {/* REPORT SUITE DIRECTORY (ALL 10 MODULES) */}
      <div className="animate-card-in animate-stagger-2 space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">
            Financial Statements &amp; Ledgers
          </h3>
          <span className="text-[11px] text-slate-400 font-medium">
            Tap any report to inspect, print PDF or share
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 sm:gap-2.5">
          {reportModules.map(mod => (
            <button
              key={mod.id}
              type="button"
              onClick={() => openReport(mod.id)}
              className={`text-left ios-liquid-tile rounded-xl p-2.5 sm:p-3 cursor-pointer flex flex-col justify-between group ${mod.hoverBorder}`}
            >
              <div className="space-y-2 w-full">
                <div className="flex items-center justify-between gap-2">
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${mod.iconBg}`}>
                    {mod.icon}
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-slate-600 transition shrink-0" />
                </div>
                <div className="min-w-0">
                  <h4 className="font-bold text-slate-900 text-xs leading-tight truncate">
                    {mod.title}
                  </h4>
                  <p className="text-[10.5px] text-slate-500 mt-0.5 leading-snug line-clamp-1">
                    {mod.subtitle}
                  </p>
                </div>
              </div>

              <div className={`mt-2 pt-1.5 border-t border-slate-100 text-[10.5px] font-bold tabular-nums w-full truncate ${mod.accentText}`}>
                {mod.metric}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* COMPLETED SALES HISTORY AUDIT TABLE */}
      <div className="animate-card-in animate-stagger-3 ios-liquid-surface rounded-2xl p-3 sm:p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 gap-2">
          <div>
            <h4 className="font-extrabold text-slate-900 text-xs sm:text-sm">
              Completed Sales History
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Recent processed invoices ({auditTableSales.length} shown · {activeFilterLabel})
            </p>
          </div>
          <button
            type="button"
            onClick={() => openReport('sales')}
            className="text-xs font-bold text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <span>Full Report</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="border border-slate-200/80 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10.5px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">Invoice #</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Customer</th>
                  <th className="py-2.5 px-3">Items</th>
                  <th className="py-2.5 px-3">Payment</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                  <th className="py-2.5 px-3 text-right">Profit</th>
                  <th className="py-2.5 px-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditTableSales.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-slate-400">
                      No invoices matched this date range.
                    </td>
                  </tr>
                ) : (
                  auditTableSales.map(sale => {
                    const eff = getEffectiveSaleFigures(sale);
                    const totalUnits = sale.items.reduce((acc, i) => acc + i.qty, 0);
                    return (
                      <tr key={sale.invNo} className="table-row-hover">
                        <td className="py-2.5 px-3 tabular-nums font-bold text-blue-600 whitespace-nowrap">
                          #{sale.invNo}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                          {new Date(sale.date).toLocaleDateString()}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-slate-900 block truncate max-w-[160px]">
                            {sale.custName || 'Walk-in'}
                          </span>
                          <span className="text-[10.5px] text-slate-400">
                            {sale.invoiceType === 'credit' ? 'Credit' : 'Cash'}
                            {sale.status === 'CANCELLED' && (
                              <span className="text-rose-600 font-bold"> · Void</span>
                            )}
                            {sale.returnStatus === 'FULL' && (
                              <span className="text-rose-600 font-bold"> · Returned</span>
                            )}
                            {sale.returnStatus === 'PARTIAL' && (
                              <span className="text-amber-600 font-bold"> · Partial Ret</span>
                            )}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 tabular-nums whitespace-nowrap">
                          {sale.items.length} item{sale.items.length === 1 ? '' : 's'} ({totalUnits}u)
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 font-medium whitespace-nowrap">
                          {sale.paymentMethod}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-slate-900 whitespace-nowrap">
                          {sale.returnStatus === 'FULL' ? (
                            <span className="text-rose-600">{currency} 0</span>
                          ) : (
                            `${currency} ${eff.revenue.toLocaleString()}`
                          )}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right tabular-nums font-bold whitespace-nowrap ${
                            sale.returnStatus === 'FULL' ? 'text-slate-400' : 'text-emerald-600'
                          }`}
                        >
                          {!canViewFinancials
                            ? '••••'
                            : sale.returnStatus === 'FULL'
                            ? `${currency} 0`
                            : `+${currency} ${eff.profit.toLocaleString()}`}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1">
                            {canPrintOrShareInvoicePerm && (
                              <button
                                type="button"
                                onClick={() => onViewReceipt(sale)}
                                className="p-1.5 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                                title="Print Receipt"
                              >
                                <Printer className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canEditSalePerm && onEditSale && sale.status !== 'CANCELLED' && (
                              <button
                                type="button"
                                onClick={() => onEditSale(sale)}
                                className="p-1.5 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-blue-50 transition cursor-pointer"
                                title="Edit Invoice"
                              >
                                <Edit className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDeleteSalePerm && onDeleteSale && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteSaleModal(sale);
                                  setDeleteMode(sale.status === 'CANCELLED' ? 'permanent' : 'cancel');
                                  setCancelReason('Customer request / cancelled');
                                }}
                                className="p-1.5 text-slate-500 hover:text-rose-600 rounded-lg hover:bg-rose-50 transition cursor-pointer"
                                title={sale.status === 'CANCELLED' ? 'Delete Permanently' : 'Delete / Void Invoice'}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canReturnPerm && onOpenSalesReturn && sale.returnStatus !== 'FULL' && sale.status !== 'CANCELLED' && (
                              <button
                                type="button"
                                onClick={() => onOpenSalesReturn(sale)}
                                className="p-1.5 text-slate-500 hover:text-amber-600 rounded-lg hover:bg-amber-50 transition cursor-pointer"
                                title="Process Sales Return & Refund"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* FULL-SCREEN REPORT WORKSPACE (Portaled cleanly to document.body) */}
      {activeReportModal &&
        (() => {
          const q = reportSearch.trim().toLowerCase();
          const reportTitle =
            activeReportModal === 'wholesale'
              ? 'Wholesale B2B Report'
              : activeReportModal === 'sales'
              ? 'Sales & Revenue Report'
              : activeReportModal === 'expenses'
              ? 'Daily Expenses Report'
              : activeReportModal === 'inventory'
              ? 'Inventory Valuation'
              : activeReportModal === 'khata'
              ? 'Customer Khata Report'
              : activeReportModal === 'pnl'
              ? 'Profit & Loss Statement'
              : activeReportModal === 'closings'
              ? 'Daily Closings Report'
              : activeReportModal === 'purchases'
              ? 'Stock Inward Ledger'
              : activeReportModal === 'top_products'
              ? 'Top Selling Products'
              : 'Returns & Refunds';

          const filteredReportWholesaleSales = wholesaleSales.filter(
            s =>
              !q ||
              s.invNo.toLowerCase().includes(q) ||
              (s.custName || '').toLowerCase().includes(q) ||
              (s.retailerShopName || '').toLowerCase().includes(q) ||
              s.items.some(i => i.name.toLowerCase().includes(q))
          );
          const filteredReportRetailers = retailerStats.filter(
            r =>
              !q ||
              r.name.toLowerCase().includes(q) ||
              r.shopName.toLowerCase().includes(q) ||
              r.city.toLowerCase().includes(q) ||
              r.phone.toLowerCase().includes(q)
          );
          const filteredReportSales = filteredSales.filter(
            s =>
              !q ||
              s.invNo.toLowerCase().includes(q) ||
              (s.custName || '').toLowerCase().includes(q) ||
              (s.custPhone || '').toLowerCase().includes(q) ||
              (s.paymentMethod || '').toLowerCase().includes(q) ||
              s.items.some(i => i.name.toLowerCase().includes(q))
          );
          const filteredReportExpenses = filteredExpenses.filter(
            e =>
              !q ||
              e.description.toLowerCase().includes(q) ||
              e.category.toLowerCase().includes(q) ||
              (e.paymentMethod || '').toLowerCase().includes(q)
          );
          const filteredReportInventory = data.inventory.filter(
            item =>
              !q ||
              item.name.toLowerCase().includes(q) ||
              item.category.toLowerCase().includes(q) ||
              (item.imei || '').toLowerCase().includes(q)
          );
          const filteredReportKhata = data.khata.filter(
            c =>
              !q ||
              c.name.toLowerCase().includes(q) ||
              c.phone.toLowerCase().includes(q) ||
              (c.address || '').toLowerCase().includes(q)
          );
          const filteredReportClosings = closingsHistory.filter(
            rec =>
              !q ||
              (rec.date || '').toLowerCase().includes(q) ||
              (rec.closedBy || '').toLowerCase().includes(q)
          );
          const filteredReportPurchases = filteredPurchases.filter(
            p => !q || p.itemTitle.toLowerCase().includes(q)
          );
          const filteredReportTopProducts = topSellingList.filter(
            p => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
          );
          const filteredReportReturns = filteredReturns.filter(
            ret =>
              !q ||
              ret.returnNo.toLowerCase().includes(q) ||
              ret.originalInvNo.toLowerCase().includes(q) ||
              ret.customerName.toLowerCase().includes(q) ||
              ret.items.some(i => i.name.toLowerCase().includes(q))
          );

          const fullScreenContent = (
            <div className="fixed inset-0 z-50 h-[100dvh] bg-slate-50 flex flex-col overflow-hidden animate-tab-enter print:hidden">
              {/* Pinned Top Header */}
              <div className="app-fullscreen-modal-header shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 pt-[calc(env(safe-area-inset-top,0px)+0.65rem)] sm:pt-3 pb-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => setActiveReportModal(null)}
                    className="w-9 h-9 rounded-full hover:bg-slate-100 text-slate-700 flex items-center justify-center transition cursor-pointer shrink-0"
                    aria-label="Back to Reports"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight truncate">
                      {reportTitle}
                    </h2>
                    <p className="text-[11px] text-slate-500 truncate">
                      {shopName} · {activeFilterLabel}
                    </p>
                  </div>
                </div>

                {canExportReports && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleShareWhatsAppReport(activeReportModal)}
                      className="h-8.5 px-2.5 sm:px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-xs rounded-lg inline-flex items-center gap-1.5 transition cursor-pointer"
                      title="Share on WhatsApp"
                    >
                      <Share2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="hidden sm:inline">WhatsApp</span>
                    </button>
                    <button
                      type="button"
                      onClick={handlePrintCurrentReport}
                      className="h-8.5 px-2.5 sm:px-3 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 shrink-0" />
                      <span>Print PDF</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Compact Report Switcher, Period Bar & Search */}
              <div className="shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 py-2 space-y-2">
                {/* Report Switcher Strip */}
                <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
                  {reportModules
                    .filter(m => !(m.id === 'pnl' && !canViewFinancials))
                    .map(mod => {
                      const isCurrent = activeReportModal === mod.id;
                      return (
                        <button
                          key={mod.id}
                          type="button"
                          onClick={() => {
                            setReportSearch('');
                            setActiveReportModal(mod.id);
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                            isCurrent
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                          }`}
                        >
                          {mod.title}
                        </button>
                      );
                    })}
                </div>

                {/* Period & Search Row */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
                    {DATE_FILTER_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDateFilterMode(opt.id)}
                        className={`px-2 py-1 rounded-md font-bold text-[10.5px] transition cursor-pointer shrink-0 whitespace-nowrap ${
                          dateFilterMode === opt.id
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {activeReportModal !== 'pnl' && (
                    <div className="relative w-full sm:w-64 shrink-0">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={reportSearch}
                        onChange={e => setReportSearch(e.target.value)}
                        placeholder="Search in report..."
                        className="compact-mobile-input w-full h-8 pl-8 pr-7 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                      />
                      {reportSearch && (
                        <button
                          type="button"
                          onClick={() => setReportSearch('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {dateFilterMode === 'custom' && (
                  <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-500 text-[11px]">From:</span>
                    <input
                      type="date"
                      value={customStartDate}
                      onChange={e => setCustomStartDate(e.target.value)}
                      className="compact-mobile-input bg-slate-50 border border-slate-200 text-slate-900 px-2 h-7 rounded-lg text-[11px]"
                    />
                    <span className="font-semibold text-slate-500 text-[11px]">To:</span>
                    <input
                      type="date"
                      value={customEndDate}
                      onChange={e => setCustomEndDate(e.target.value)}
                      className="compact-mobile-input bg-slate-50 border border-slate-200 text-slate-900 px-2 h-7 rounded-lg text-[11px]"
                    />
                  </div>
                )}
              </div>

              {/* Compact Summary Strip (Low Height — keeps table immediately visible) */}
              {activeReportModal === 'wholesale' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Wholesale Sales ({wholesaleSales.length})</span>
                    <span className="text-sm font-extrabold tabular-nums text-purple-700">{currency} {totalWholesaleRevenue.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Cost (COGS)</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-800">
                      {canViewFinancials ? `${currency} ${totalWholesaleCost.toLocaleString()}` : `${currency} ••••`}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Net Profit</span>
                    <span className={`text-sm font-extrabold tabular-nums ${totalWholesaleProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {canViewFinancials ? `+${currency} ${totalWholesaleProfit.toLocaleString()}` : 'Restricted'}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Discounts ({totalWholesaleUnits} pcs)</span>
                    <span className="text-sm font-extrabold tabular-nums text-amber-700">{currency} {totalWholesaleDiscountsGiven.toLocaleString()}</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'sales' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">{totalRefundsAmount > 0 ? 'Net Revenue' : 'Gross Revenue'}</span>
                    <span className="text-sm font-extrabold tabular-nums text-blue-700">{currency} {netSalesRevenue.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">COGS</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-800">
                      {canViewFinancials ? `${currency} ${netCOGS.toLocaleString()}` : `${currency} ••••`}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Net Profit</span>
                    <span className="text-sm font-extrabold tabular-nums text-emerald-600">
                      {!canViewFinancials ? 'Restricted' : `${netProfit >= 0 ? '+' : ''}${currency} ${netProfit.toLocaleString()}`}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Invoices Shown</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{filteredReportSales.length}</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'expenses' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 divide-x divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Total Expenses ({activeFilterLabel})</span>
                    <span className="text-sm font-extrabold tabular-nums text-rose-600">{currency} {totalExpenses.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Entries</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{filteredReportExpenses.length}</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'inventory' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Cost Value</span>
                    <span className="text-sm font-extrabold tabular-nums text-indigo-700">
                      {canViewFinancials ? `${currency} ${stockValuationCost.toLocaleString()}` : `${currency} ••••`}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Retail Value</span>
                    <span className="text-sm font-extrabold tabular-nums text-blue-700">{currency} {stockValuationRetail.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Expected Profit</span>
                    <span className="text-sm font-extrabold tabular-nums text-emerald-600">
                      {canViewFinancials ? `+${currency} ${(stockValuationRetail - stockValuationCost).toLocaleString()}` : 'Restricted'}
                    </span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Total Units</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{totalStockUnits.toLocaleString()} pcs</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'khata' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-3 divide-x divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Pending Receivables</span>
                    <span className="text-sm font-extrabold tabular-nums text-purple-700">{currency} {totalUdhar.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Debtor Accounts</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{debtorCustomersCount}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Total Accounts</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-700">{filteredReportKhata.length}</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'purchases' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 divide-x divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Total Stock Purchase Cost</span>
                    <span className="text-sm font-extrabold tabular-nums text-amber-700">{currency} {totalPurchasesAmount.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Records</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{filteredReportPurchases.length}</span>
                  </div>
                </div>
              )}

              {activeReportModal === 'returns' && (
                <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-3 divide-x divide-slate-100">
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Total Refunded</span>
                    <span className="text-sm font-extrabold tabular-nums text-rose-600">{currency} {totalRefundsAmount.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Cost Reversed</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-800">{currency} {totalCostReversed.toLocaleString()}</span>
                  </div>
                  <div className="px-3 py-2">
                    <span className="text-[10px] font-semibold text-slate-500 block">Return Bills</span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900">{filteredReportReturns.length}</span>
                  </div>
                </div>
              )}

              {/* Scrollable Main Data Area */}
              <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] space-y-3 text-xs">
                {/* REPORT: WHOLESALE & RETAILER B2B */}
                {activeReportModal === 'wholesale' && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <h4 className="font-extrabold text-slate-800 text-xs flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-purple-600" />
                          <span>Retailer Breakdown ({filteredReportRetailers.length})</span>
                        </h4>
                      </div>
                      <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full min-w-[600px] text-left border-collapse text-xs">
                          <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-3">Retailer</th>
                              <th className="py-2 px-3">Shop &amp; City</th>
                              <th className="py-2 px-3">Phone</th>
                              <th className="py-2 px-3 text-center">Bills</th>
                              <th className="py-2 px-3 text-right">Purchases</th>
                              <th className="py-2 px-3 text-right">Net Profit</th>
                              <th className="py-2 px-3 text-right">Discounts</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredReportRetailers.length === 0 ? (
                              <tr>
                                <td colSpan={7} className="text-center py-6 text-slate-400">
                                  No wholesale transactions recorded for this period.
                                </td>
                              </tr>
                            ) : (
                              filteredReportRetailers.map((r, idx) => (
                                <tr key={idx} className="table-row-hover">
                                  <td className="py-2 px-3 font-bold text-slate-900">{r.name}</td>
                                  <td className="py-2 px-3 text-slate-600">
                                    {r.shopName !== '-' ? r.shopName : ''} {r.city !== '-' ? `(${r.city})` : '-'}
                                  </td>
                                  <td className="py-2 px-3 tabular-nums text-[11px] text-slate-500">{r.phone}</td>
                                  <td className="py-2 px-3 text-center tabular-nums font-bold">{r.invoicesCount}</td>
                                  <td className="py-2 px-3 text-right tabular-nums font-bold text-slate-900">
                                    {currency} {r.totalPurchased.toLocaleString()}
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums font-bold text-emerald-600">
                                    {canViewFinancials ? `+${currency} ${r.totalProfit.toLocaleString()}` : '••••'}
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums font-bold text-amber-600">
                                    {currency} {r.totalDiscounts.toLocaleString()}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <h4 className="font-extrabold text-slate-800 text-xs flex items-center gap-1.5">
                        <Receipt className="w-3.5 h-3.5 text-blue-600" />
                        <span>Wholesale Invoices ({filteredReportWholesaleSales.length})</span>
                      </h4>
                      <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full min-w-[680px] text-left border-collapse text-xs">
                          <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-3">Inv #</th>
                              <th className="py-2 px-3">Date</th>
                              <th className="py-2 px-3">Retailer</th>
                              <th className="py-2 px-3">Products</th>
                              <th className="py-2 px-3">Payment</th>
                              <th className="py-2 px-3 text-right">Discount</th>
                              <th className="py-2 px-3 text-right">Total</th>
                              <th className="py-2 px-3 text-right">Profit</th>
                              <th className="py-2 px-3 text-center">Receipt</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredReportWholesaleSales.length === 0 ? (
                              <tr>
                                <td colSpan={9} className="text-center py-6 text-slate-400">
                                  No wholesale invoices recorded in this period.
                                </td>
                              </tr>
                            ) : (
                              filteredReportWholesaleSales.map(s => (
                                <tr key={s.invNo} className="table-row-hover">
                                  <td className="py-2 px-3 tabular-nums font-bold text-purple-600">#{s.invNo}</td>
                                  <td className="py-2 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                                    {new Date(s.date).toLocaleDateString()}
                                  </td>
                                  <td className="py-2 px-3 font-semibold text-slate-900">
                                    {s.custName}
                                    {s.retailerShopName && (
                                      <span className="block text-[10px] text-slate-400">{s.retailerShopName}</span>
                                    )}
                                  </td>
                                  <td className="py-2 px-3 text-slate-700">
                                    {s.items.map((i, idx) => (
                                      <span key={idx} className="block text-[11px]">
                                        {i.name} (x{i.qty}) @ {currency} {(i.wholesalePrice || i.salePrice).toLocaleString()}
                                      </span>
                                    ))}
                                  </td>
                                  <td className="py-2 px-3 font-medium text-slate-700">{s.paymentMethod}</td>
                                  <td className="py-2 px-3 text-right tabular-nums font-bold text-amber-600">
                                    {currency} {((s.wholesaleSavings || 0) + (s.discount || 0)).toLocaleString()}
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums font-bold text-slate-900">
                                    {currency} {getEffectiveSaleFigures(s).revenue.toLocaleString()}
                                  </td>
                                  <td
                                    className={`py-2 px-3 text-right tabular-nums font-bold ${
                                      s.returnStatus === 'FULL' ? 'text-slate-400' : 'text-emerald-600'
                                    }`}
                                  >
                                    {!canViewFinancials
                                      ? '••••'
                                      : s.returnStatus === 'FULL'
                                      ? `${currency} 0 (Ret)`
                                      : `+${currency} ${getEffectiveSaleFigures(s).profit.toLocaleString()}`}
                                  </td>
                                  <td className="py-2 px-3 text-center">
                                    {canPrintOrShareInvoicePerm ? (
                                      <button
                                        type="button"
                                        onClick={() => onViewReceipt(s)}
                                        className="p-1 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                                        title="View Wholesale Receipt"
                                      >
                                        <Printer className="w-3.5 h-3.5" />
                                      </button>
                                    ) : (
                                      <span className="text-slate-300">—</span>
                                    )}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* REPORT 1: SALES & REVENUE */}
                {activeReportModal === 'sales' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[600px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Inv #</th>
                          <th className="py-2 px-3">Type</th>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Customer</th>
                          <th className="py-2 px-3">Method</th>
                          <th className="py-2 px-3 text-right">Total</th>
                          <th className="py-2 px-3 text-right">Profit</th>
                          <th className="py-2 px-3 text-center">Receipt</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportSales.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="text-center py-8 text-slate-400">
                              No sales found matching this filter.
                            </td>
                          </tr>
                        ) : (
                          filteredReportSales.map(s => {
                            const eff = getEffectiveSaleFigures(s);
                            return (
                              <tr key={s.invNo} className="table-row-hover">
                                <td className="py-2 px-3 tabular-nums font-bold text-blue-600 whitespace-nowrap">
                                  #{s.invNo}
                                  {eff.isFullReturn && (
                                    <span className="ml-1.5 text-[10px] font-bold text-rose-600">· Ret</span>
                                  )}
                                  {eff.isPartialReturn && (
                                    <span className="ml-1.5 text-[10px] font-bold text-amber-600">· Part</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 font-semibold capitalize">{s.invoiceType || 'Cash'}</td>
                                <td className="py-2 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                                  {new Date(s.date).toLocaleDateString()}
                                </td>
                                <td className="py-2 px-3 font-bold text-slate-800">{s.custName}</td>
                                <td className="py-2 px-3 text-slate-600">{s.paymentMethod}</td>
                                <td className="py-2 px-3 text-right tabular-nums font-bold">
                                  {currency} {eff.revenue.toLocaleString()}
                                </td>
                                <td
                                  className={`py-2 px-3 text-right tabular-nums font-bold ${
                                    eff.isFullReturn ? 'text-slate-400' : 'text-emerald-600'
                                  }`}
                                >
                                  {!canViewFinancials
                                    ? '••••'
                                    : eff.isFullReturn
                                    ? `${currency} 0`
                                    : `+${currency} ${eff.profit.toLocaleString()}`}
                                </td>
                                <td className="py-2 px-3 text-center">
                                  {canPrintOrShareInvoicePerm ? (
                                    <button
                                      type="button"
                                      onClick={() => onViewReceipt(s)}
                                      className="p-1 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                                      title="View Receipt"
                                    >
                                      <Printer className="w-3.5 h-3.5" />
                                    </button>
                                  ) : (
                                    <span className="text-slate-300">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 2: DAILY EXPENSES */}
                {activeReportModal === 'expenses' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[520px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Description</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3">Method</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportExpenses.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="text-center py-8 text-slate-400">
                              No expenses recorded in this period.
                            </td>
                          </tr>
                        ) : (
                          filteredReportExpenses.map(e => (
                            <tr key={e.id} className="table-row-hover">
                              <td className="py-2 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                                {new Date(e.date).toLocaleDateString()}
                              </td>
                              <td className="py-2 px-3 font-semibold text-slate-900">{e.description}</td>
                              <td className="py-2 px-3 text-slate-600">{e.category}</td>
                              <td className="py-2 px-3">{e.paymentMethod || 'Cash'}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-rose-600">
                                {currency} {e.amount.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 3: INVENTORY VALUATION */}
                {activeReportModal === 'inventory' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[580px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Product Title</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3 text-center">Stock Qty</th>
                          <th className="py-2 px-3 text-right">Cost Price</th>
                          <th className="py-2 px-3 text-right">Sale Price</th>
                          <th className="py-2 px-3 text-right">Total Valuation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportInventory.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="text-center py-8 text-slate-400">
                              No matching products found.
                            </td>
                          </tr>
                        ) : (
                          filteredReportInventory.map(item => {
                            const val = getInventoryItemValuation(item);
                            return (
                              <tr key={item.id} className="table-row-hover">
                                <td className="py-2 px-3 font-bold text-slate-900">{item.name}</td>
                                <td className="py-2 px-3 text-slate-500">{item.category}</td>
                                <td className="py-2 px-3 text-center tabular-nums font-bold">
                                  <span className={item.qty <= 1 ? 'text-rose-600 font-bold' : ''}>{item.qty}</span>
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums">
                                  {canViewFinancials ? `${currency} ${item.costPrice.toLocaleString()}` : '••••'}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums font-bold">
                                  {currency} {item.salePrice.toLocaleString()}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums font-extrabold text-indigo-700">
                                  {canViewFinancials ? `${currency} ${val.costValue.toLocaleString()}` : '••••'}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 4: CUSTOMER KHATA */}
                {activeReportModal === 'khata' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[550px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Customer Name</th>
                          <th className="py-2 px-3">Primary Phone</th>
                          <th className="py-2 px-3">Location</th>
                          <th className="py-2 px-3 text-center">Entries</th>
                          <th className="py-2 px-3 text-right">Outstanding Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportKhata.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="text-center py-8 text-slate-400">
                              No customer Khata records found.
                            </td>
                          </tr>
                        ) : (
                          filteredReportKhata.map(c => (
                            <tr key={c.id} className="table-row-hover">
                              <td className="py-2 px-3 font-bold text-slate-900">{c.name}</td>
                              <td className="py-2 px-3 tabular-nums">{c.phone}</td>
                              <td className="py-2 px-3 text-slate-500">{c.address || '-'}</td>
                              <td className="py-2 px-3 text-center tabular-nums">{c.history.length}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-purple-700">
                                {currency} {c.balance.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 5: PROFIT & LOSS STATEMENT */}
                {activeReportModal === 'pnl' && (
                  <div className="max-w-2xl mx-auto bg-white p-4 rounded-xl border border-slate-200 space-y-2.5">
                    <h4 className="font-extrabold text-xs sm:text-sm border-b border-slate-200 pb-2 text-slate-800">
                      Comprehensive Financial Statement · {activeFilterLabel}
                    </h4>

                    <div className="space-y-1.5 text-xs">
                      <div className="flex justify-between py-1.5 border-b border-slate-100">
                        <span className="font-semibold text-slate-700">Gross Sales Revenue</span>
                        <span className="tabular-nums font-bold text-slate-900">
                          {currency} {totalSalesRevenue.toLocaleString()}
                        </span>
                      </div>

                      {totalRefundsAmount > 0 && (
                        <div className="flex justify-between py-1.5 border-b border-slate-100 text-amber-700">
                          <span>Less: Sales Returns &amp; Refunds</span>
                          <span className="tabular-nums font-bold">
                            -{currency} {totalRefundsAmount.toLocaleString()}
                          </span>
                        </div>
                      )}

                      <div className="flex justify-between py-1.5 border-b border-slate-100 text-slate-600">
                        <span>Less: Cost of Goods Sold (Net COGS)</span>
                        <span className="tabular-nums font-bold text-slate-700">
                          -{currency} {netCOGS.toLocaleString()}
                        </span>
                      </div>

                      <div className="flex justify-between py-2 border-b border-slate-200 font-bold bg-slate-50 px-2.5 rounded-lg">
                        <span className="text-slate-900">Gross Operating Profit</span>
                        <span className="tabular-nums text-emerald-700">
                          {currency} {grossProfit.toLocaleString()}
                        </span>
                      </div>

                      <div className="flex justify-between py-1.5 border-b border-slate-100 text-rose-600">
                        <span>Less: Operational Shop Expenses</span>
                        <span className="tabular-nums font-bold">
                          -{currency} {totalExpenses.toLocaleString()}
                        </span>
                      </div>

                      <div className="flex justify-between py-2.5 border-t-2 border-slate-900 font-extrabold text-sm">
                        <span className="text-slate-900">Net Business Profit</span>
                        <span className={`tabular-nums ${netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {currency} {netProfit.toLocaleString()}
                        </span>
                      </div>

                      <div className="flex justify-between py-1 text-slate-500 text-[11px] tabular-nums">
                        <span>Net Profit Margin</span>
                        <span className="font-bold">{netMarginPercent}%</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* REPORT 6: DAILY CLOSINGS */}
                {activeReportModal === 'closings' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[580px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Date &amp; Time</th>
                          <th className="py-2 px-3">Cashier</th>
                          <th className="py-2 px-3 text-right">Physical Cash</th>
                          <th className="py-2 px-3 text-right">Digital Accounts</th>
                          <th className="py-2 px-3 text-right">Grand Total</th>
                          <th className="py-2 px-3 text-right">Difference</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportClosings.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="text-center py-8 text-slate-400">
                              No daily closing records in selected period.
                            </td>
                          </tr>
                        ) : (
                          filteredReportClosings.map(rec => (
                            <tr key={rec.id} className="table-row-hover">
                              <td className="py-2 px-3 tabular-nums font-bold whitespace-nowrap">
                                {rec.date} ({rec.time})
                              </td>
                              <td className="py-2 px-3">{rec.closedBy}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-emerald-600">
                                {currency} {rec.totalCash.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-blue-600">
                                {currency} {rec.totalOnline.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-extrabold text-slate-900">
                                {currency} {rec.grandTotal.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold">
                                {rec.difference === 0
                                  ? 'Matched'
                                  : `${(rec.difference || 0) > 0 ? '+' : ''}${currency} ${(rec.difference || 0).toLocaleString()}`}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 7: PURCHASES LEDGER */}
                {activeReportModal === 'purchases' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[520px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Item Name</th>
                          <th className="py-2 px-3 text-center">Qty Purchased</th>
                          <th className="py-2 px-3 text-right">Cost Price</th>
                          <th className="py-2 px-3 text-right">Total Investment</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportPurchases.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="text-center py-8 text-slate-400">
                              No purchases recorded in this period.
                            </td>
                          </tr>
                        ) : (
                          filteredReportPurchases.map(p => (
                            <tr key={p.id} className="table-row-hover">
                              <td className="py-2 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                                {new Date(p.date).toLocaleDateString()}
                              </td>
                              <td className="py-2 px-3 font-bold text-slate-900">{p.itemTitle}</td>
                              <td className="py-2 px-3 text-center tabular-nums font-bold">{p.qty}</td>
                              <td className="py-2 px-3 text-right tabular-nums">
                                {currency} {p.costPrice.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-amber-700">
                                {currency} {p.total.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 8: TOP SELLING PRODUCTS */}
                {activeReportModal === 'top_products' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[520px] text-left border-collapse">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Rank</th>
                          <th className="py-2 px-3">Product Name</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3 text-center">Units Sold</th>
                          <th className="py-2 px-3 text-right">Revenue Generated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {filteredReportTopProducts.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="text-center py-8 text-slate-400">
                              No product sales recorded in this period.
                            </td>
                          </tr>
                        ) : (
                          filteredReportTopProducts.map((p, idx) => (
                            <tr key={p.id} className="table-row-hover">
                              <td className="py-2 px-3 font-bold text-slate-400 tabular-nums">#{idx + 1}</td>
                              <td className="py-2 px-3 font-bold text-slate-900">{p.name}</td>
                              <td className="py-2 px-3 text-slate-500">{p.category}</td>
                              <td className="py-2 px-3 text-center tabular-nums font-bold text-blue-600">
                                {p.unitsSold}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-extrabold text-slate-900">
                                {currency} {p.totalRevenue.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* REPORT 9: SALES RETURNS & REFUNDS */}
                {activeReportModal === 'returns' && (
                  <div className="bg-white w-full overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full min-w-[650px] text-left border-collapse text-xs">
                      <thead className="bg-slate-50 font-bold text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Return #</th>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Inv #</th>
                          <th className="py-2 px-3">Customer</th>
                          <th className="py-2 px-3">Returned Items &amp; IMEIs</th>
                          <th className="py-2 px-3">Reason</th>
                          <th className="py-2 px-3">Method</th>
                          <th className="py-2 px-3 text-right">Refund Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredReportReturns.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="text-center py-8 text-slate-400">
                              No sales returns recorded in this period.
                            </td>
                          </tr>
                        ) : (
                          filteredReportReturns.map(ret => (
                            <tr key={ret.id} className="table-row-hover">
                              <td className="py-2 px-3 tabular-nums font-bold text-amber-700">#{ret.returnNo}</td>
                              <td className="py-2 px-3 text-slate-500 tabular-nums text-[11px] whitespace-nowrap">
                                {new Date(ret.returnDate).toLocaleDateString()}
                              </td>
                              <td className="py-2 px-3 tabular-nums font-semibold text-blue-600">
                                #{ret.originalInvNo}
                              </td>
                              <td className="py-2 px-3 font-bold text-slate-900">{ret.customerName}</td>
                              <td className="py-2 px-3">
                                {ret.items.map((i, idx) => (
                                  <div key={idx} className="text-[11px]">
                                    <span className="font-semibold text-slate-800">
                                      {i.name} (x{i.qty})
                                    </span>
                                    {i.imeis && i.imeis.length > 0 && (
                                      <div className="text-[10px] tabular-nums text-purple-700">
                                        IMEI: {i.imeis.join(', ')}
                                      </div>
                                    )}
                                    {i.imei && !i.imeis && (
                                      <div className="text-[10px] tabular-nums text-purple-700">
                                        IMEI: {i.imei}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </td>
                              <td className="py-2 px-3 text-slate-600 text-[11px]">{ret.reason}</td>
                              <td className="py-2 px-3 text-slate-700 font-semibold">{ret.refundPaymentMethod}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-rose-600">
                                -{currency} {ret.totalRefundAmount.toLocaleString()}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );

          return typeof document !== 'undefined'
            ? createPortal(fullScreenContent, document.body)
            : fullScreenContent;
        })()}

      {/* HIDDEN PRINTABLE REPORT AREA FOR PDF EXPORT */}
      {activeReportModal && (
        <div id="printable-report-area" className="hidden print:block font-sans text-xs">
          <div style={{ textAlign: 'center', borderBottom: '2px solid #000', paddingBottom: '12px', marginBottom: '16px' }}>
            <h1 style={{ fontSize: '18px', fontWeight: 'bold', margin: '0 0 4px 0' }}>{shopName}</h1>
            <p style={{ margin: '2px 0', fontSize: '11px' }}>
              {data.settings.address} | Ph: {data.settings.phone}
            </p>
            <h2 style={{ fontSize: '14px', fontWeight: 'bold', margin: '8px 0 0 0', textTransform: 'uppercase' }}>
              {activeReportModal === 'wholesale' && 'WHOLESALE & RETAILER B2B REPORT'}
              {activeReportModal === 'sales' && 'SALES & REVENUE REPORT'}
              {activeReportModal === 'expenses' && 'DAILY EXPENSES REPORT'}
              {activeReportModal === 'inventory' && 'INVENTORY & VALUATION REPORT'}
              {activeReportModal === 'khata' && 'CUSTOMER CREDIT / KHATA REPORT'}
              {activeReportModal === 'pnl' && 'PROFIT & LOSS STATEMENT'}
              {activeReportModal === 'closings' && 'DAILY CLOSING REPORT'}
              {activeReportModal === 'purchases' && 'PURCHASES LEDGER REPORT'}
              {activeReportModal === 'top_products' && 'TOP SELLING PRODUCTS REPORT'}
              {activeReportModal === 'returns' && 'SALES RETURNS & REFUNDS REPORT'}
            </h2>
            <p style={{ fontSize: '10px', color: '#666', margin: '4px 0 0 0' }}>
              Period: {activeFilterLabel} | Generated on: {new Date().toLocaleString()}
            </p>
          </div>

          <div style={{ marginBottom: '16px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', borderBottom: '1px solid #000' }}>
                  <th style={{ padding: '6px', textAlign: 'left' }}>Item / Description</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>Amount / Details</th>
                </tr>
              </thead>
              <tbody>
                {activeReportModal === 'pnl' ? (
                  <>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Net Sales Revenue (Post-Returns)
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {netSalesRevenue.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Net Cost of Goods Sold (COGS)
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        -{currency} {netCOGS.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>Gross Profit</td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {grossProfit.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Total Operational Expenses
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        -{currency} {totalExpenses.toLocaleString()}
                      </td>
                    </tr>
                    <tr style={{ fontWeight: 'bold', fontSize: '12px' }}>
                      <td style={{ padding: '8px', borderTop: '2px solid #000' }}>Net Profit</td>
                      <td style={{ padding: '8px', borderTop: '2px solid #000', textAlign: 'right' }}>
                        {currency} {netProfit.toLocaleString()}
                      </td>
                    </tr>
                  </>
                ) : activeReportModal === 'wholesale' ? (
                  <>
                    <tr style={{ background: '#f8fafc', fontWeight: 'bold' }}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>Total Wholesale Revenue</td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right' }}>
                        {currency} {totalWholesaleRevenue.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>Wholesale Cost (COGS)</td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right' }}>
                        -{currency} {totalWholesaleCost.toLocaleString()}
                      </td>
                    </tr>
                    <tr style={{ fontWeight: 'bold' }}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>Wholesale Net Profit</td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', color: '#16a34a' }}>
                        {currency} {totalWholesaleProfit.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Total Retailer Discounts Given
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right' }}>
                        {currency} {totalWholesaleDiscountsGiven.toLocaleString()}
                      </td>
                    </tr>
                    {wholesaleSales.map(s => (
                      <tr key={s.invNo}>
                        <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                          Invoice #{s.invNo} - {s.custName} {s.retailerShopName ? `(${s.retailerShopName})` : ''} (
                          {new Date(s.date).toLocaleDateString()})
                        </td>
                        <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                          {currency} {getEffectiveSaleFigures(s).revenue.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </>
                ) : activeReportModal === 'sales' ? (
                  filteredSales.map(s => (
                    <tr key={s.invNo}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Invoice #{s.invNo} - {s.custName} ({new Date(s.date).toLocaleDateString()})
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {getEffectiveSaleFigures(s).revenue.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'expenses' ? (
                  filteredExpenses.map(e => (
                    <tr key={e.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        {e.description} [{e.category}] ({new Date(e.date).toLocaleDateString()})
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {e.amount.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'inventory' ? (
                  (data.inventory || [])
                    .filter(i => i.status !== 'ARCHIVED')
                    .map(i => (
                      <tr key={i.id}>
                        <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                          {i.name} ({i.category}) - Qty: {i.qty}
                        </td>
                        <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                          {currency} {getInventoryItemValuation(i).costValue.toLocaleString()}
                        </td>
                      </tr>
                    ))
                ) : activeReportModal === 'khata' ? (
                  data.khata.map(c => (
                    <tr key={c.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        {c.name} ({c.phone})
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {c.balance.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'closings' ? (
                  closingsHistory.map(rec => (
                    <tr key={rec.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        {rec.date} ({rec.time}) - {rec.closedBy}
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {rec.grandTotal.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'purchases' ? (
                  filteredPurchases.map(p => (
                    <tr key={p.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        {p.itemTitle} (x{p.qty}) ({new Date(p.date).toLocaleDateString()})
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {p.total.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'top_products' ? (
                  topSellingList.map((p, idx) => (
                    <tr key={p.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        #{idx + 1} {p.name} ({p.unitsSold} units)
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        {currency} {p.totalRevenue.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : activeReportModal === 'returns' ? (
                  filteredReturns.map(r => (
                    <tr key={r.id}>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd' }}>
                        Return #{r.returnNo} - Inv #{r.originalInvNo} ({r.customerName})
                      </td>
                      <td style={{ padding: '6px', borderBottom: '1px solid #ddd', textAlign: 'right', fontWeight: 'bold' }}>
                        -{currency} {r.totalRefundAmount.toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={2} style={{ padding: '10px', textAlign: 'center' }}>
                      Audit Record Processed
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div style={{ textAlign: 'center', borderTop: '2px solid #000', paddingTop: '12px', marginTop: '20px' }}>
            <p style={{ fontWeight: 'bold', fontSize: '11px', margin: '0' }}>
              Created by HAMMAD RAZA DEVELOPMENT
            </p>
            <p style={{ fontSize: '9px', color: '#666', margin: '4px 0 0 0' }}>
              Software Developed by HAMMAD RAZA DEVELOPMENT
            </p>
          </div>
        </div>
      )}

      {/* Delete / Void Confirmation Modal (Portaled so centered properly) */}
      {deleteSaleModal &&
        (typeof document !== 'undefined'
          ? createPortal(
              <div className="fixed inset-0 z-[60] flex items-center justify-center p-2.5 sm:p-4 glass-modal-backdrop">
                <div className="glass-modal-panel animate-modal-pop rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 max-h-[82dvh] overflow-y-auto">
                  <div className="flex items-start justify-between pb-3 border-b border-slate-200/70">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                        <Trash2 className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-extrabold text-slate-900 text-base leading-tight">
                          {deleteSaleModal.status === 'CANCELLED' ? 'Delete Cancelled Invoice' : 'Delete / Void Invoice'}
                        </h3>
                        <p className="text-xs text-slate-500 tabular-nums">
                          Invoice #{deleteSaleModal.invNo} · {new Date(deleteSaleModal.date).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDeleteSaleModal(null)}
                      className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="bg-slate-50 rounded-xl p-3 border border-slate-200 text-xs space-y-1.5">
                    <div className="flex justify-between text-slate-600">
                      <span>Customer</span>
                      <span className="font-bold text-slate-800">{deleteSaleModal.custName || 'Walk-in'}</span>
                    </div>
                    <div className="flex justify-between items-center pt-1.5 border-t border-slate-200">
                      <span className="font-bold text-slate-700">Total</span>
                      <span className="tabular-nums font-black text-sm text-slate-900">
                        {currency} {deleteSaleModal.grandTotal.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {deleteSaleModal.status !== 'CANCELLED' ? (
                    <div className="space-y-2">
                      <div
                        onClick={() => setDeleteMode('cancel')}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                          deleteMode === 'cancel'
                            ? 'border-rose-400 bg-rose-50/50 shadow-2xs'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <RotateCcw className="w-4 h-4 text-rose-600" />
                          <span className="font-bold text-xs text-slate-900">
                            Void &amp; Cancel (Safe - Stock Restored)
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Restores inventory stock, marks IMEIs as available, reverses credit balance.
                        </p>
                      </div>

                      <div
                        onClick={() => setDeleteMode('permanent')}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                          deleteMode === 'permanent'
                            ? 'border-rose-400 bg-rose-50/50 shadow-2xs'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 text-rose-600" />
                          <span className="font-bold text-xs text-rose-700">Permanently Delete</span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Completely removes this invoice from records.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600">
                      Are you sure you want to permanently delete this cancelled invoice from records?
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200/70">
                    <button
                      type="button"
                      onClick={() => setDeleteSaleModal(null)}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (onDeleteSale) {
                          onDeleteSale(deleteSaleModal.invNo, deleteMode === 'permanent', cancelReason);
                        }
                        setDeleteSaleModal(null);
                      }}
                      className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-xs cursor-pointer"
                    >
                      {deleteMode === 'permanent' || deleteSaleModal.status === 'CANCELLED'
                        ? 'Permanently Delete'
                        : 'Confirm Void & Cancel'}
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )
          : null)}
    </div>
  );
};

export const ReportsTab = React.memo(ReportsTabComponent);
