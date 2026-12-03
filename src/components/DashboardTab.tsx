import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AppData } from '../types';
import { FinancialChart } from './FinancialChart';
import {
  useCashDrawer,
  CashLedgerItem,
  DashboardPeriodFilter,
  DashboardPeriodMode,
  isDateInDashboardPeriod,
} from '../utils/useCashDrawer';
import { getEffectiveSaleFigures } from '../utils/profitCalculator';
import { getInventoryItemValuation } from '../utils/inventoryValuation';
import {
  TrendingUp,
  Receipt,
  ShoppingBag,
  Layers,
  ArrowRight,
  ArrowLeft,
  Plus,
  ShoppingCart,
  UserPlus,
  CheckCircle2,
  Package,
  Sparkles,
  AlertCircle,
  Wallet,
  Sliders,
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  CalendarCheck,
  X,
  Banknote,
  Search,
  Truck,
  Eye,
  Store,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { TotpSetupModal } from './TotpSetupModal';
import { saveUserToFirestore } from '../utils/storage';
import { useToast } from './Toast';
import { RolePermissions } from '../types';

interface DashboardTabProps {
  data: AppData;
  permissions?: RolePermissions;
  onSwitchTab: (tab: string) => void;
  onOpenModal: (modal: 'stock' | 'khata' | 'expense') => void;
  onOpenSettings?: () => void;
}

const DashboardTabComponent: React.FC<DashboardTabProps> = ({
  data,
  permissions,
  onSwitchTab,
  onOpenModal,
  onOpenSettings,
}) => {
  const isAdminRole = (data.currentRole || 'admin') === 'admin';
  const canViewFinancials = permissions?.canViewCostAndProfit ?? isAdminRole;
  const localTodayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  const [periodMode, setPeriodMode] = useState<DashboardPeriodMode>('live');
  const [specificDate, setSpecificDate] = useState<string>(localTodayStr);
  const [endDate, setEndDate] = useState<string>('');

  const periodFilter: DashboardPeriodFilter = useMemo(
    () => ({ mode: periodMode, specificDate, endDate: endDate || undefined }),
    [periodMode, specificDate, endDate]
  );

  // Dynamic Cash Drawer Engine filtered by selected period
  const cashDrawer = useCashDrawer(data, periodFilter);

  const latestClosing = useMemo(() => {
    const closings = data.dailyClosings || [];
    if (closings.length === 0) return null;
    return [...closings].sort((a, b) => `${b.date}T${b.time || '00:00:00'}`.localeCompare(`${a.date}T${a.time || '00:00:00'}`))[0] || null;
  }, [data.dailyClosings]);

  const periodLabel = useMemo(() => {
    switch (periodMode) {
      case 'live':
        return 'Live Drawer';
      case 'today':
        return 'Today';
      case 'weekly':
        return 'Last 7 Days';
      case 'monthly':
        return 'This Month';
      case 'yearly':
        return 'This Year';
      case 'date':
        return endDate && endDate > specificDate ? `${specificDate} → ${endDate}` : specificDate;
      case 'all':
        return 'All Time';
    }
  }, [periodMode, specificDate, endDate]);

  const { showToast } = useToast();
  // 2FA Setup Modal State for Dashboard Banner
  const [is2faModalOpen, setIs2faModalOpen] = useState(false);

  const currentUser = useMemo(() => {
    return data.currentUser || data.users?.find(u => u.role === 'admin');
  }, [data]);

  const is2faMissing = useMemo(() => {
    return currentUser && currentUser.role === 'admin' && !currentUser.is2faEnabled;
  }, [currentUser]);

  // Cash Ledger Drill-down Modal state
  const [isDrilldownOpen, setIsDrilldownOpen] = useState(false);
  const [ledgerFilter, setLedgerFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<'ALL' | 'SALE' | 'KHATA_RECOVERY' | 'EXPENSE' | 'SUPPLIER_PAYMENT'>('ALL');
  const [ledgerSearch, setLedgerSearch] = useState('');

  // Clickable Metric Box "All Details" Modal
  const [activeMetricDetail, setActiveMetricDetail] = useState<'profit' | 'expenses' | 'outflow' | 'stock' | 'credit' | null>(null);
  const [metricDetailSearch, setMetricDetailSearch] = useState('');

  // Hardware/Navigation Back button interception for Dashboard drilldown & metric modals
  useEffect(() => {
    const handleHardwareBack = (e: Event) => {
      if (is2faModalOpen) return;
      if (activeMetricDetail) {
        e.preventDefault();
        setActiveMetricDetail(null);
        return;
      }
      if (isDrilldownOpen) {
        e.preventDefault();
        setIsDrilldownOpen(false);
      }
    };
    window.addEventListener('pos-hardware-back', handleHardwareBack);
    return () => window.removeEventListener('pos-hardware-back', handleHardwareBack);
  }, [is2faModalOpen, activeMetricDetail, isDrilldownOpen]);

  // Small Eye toggle to show / hide monetary balance values (persisted in localStorage)
  const [showBalance, setShowBalance] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mobilepos_dashboard_show_balance') !== 'false';
    } catch {
      return true;
    }
  });

  const toggleShowBalance = () => {
    setShowBalance(prev => {
      const next = !prev;
      try {
        localStorage.setItem('mobilepos_dashboard_show_balance', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Separate Eye toggle to show / hide the 4 bottom metric boxes (persisted in localStorage)
  const [showBottomMetrics, setShowBottomMetrics] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mobilepos_dashboard_show_bottom_metrics') !== 'false';
    } catch {
      return true;
    }
  });

  const toggleShowBottomMetrics = () => {
    setShowBottomMetrics(prev => {
      const next = !prev;
      try {
        localStorage.setItem('mobilepos_dashboard_show_bottom_metrics', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Low Stock items (active non-archived only) according to custom threshold or default 2
  const threshold = data.settings.lowStockThreshold ?? 2;
  const lowStockItems = useMemo(
    () => (data.inventory || []).filter(i => i.status !== 'ARCHIVED' && (i.qty || 0) <= threshold),
    [data.inventory, threshold]
  );

  const totalInStockUnits = useMemo(
    () =>
      (data.inventory || []).reduce(
        (acc, i) => (i.status === 'ARCHIVED' ? acc : acc + Math.max(0, Number(i.qty) || 0)),
        0
      ),
    [data.inventory]
  );

  // Selected period credit (Udhar) calculated in real time
  const periodCreditIssued = useMemo(() => {
    let total = 0;
    (data.khata || []).forEach(cust => {
      (cust.history || []).forEach(tx => {
        if (
          tx.type === 'credit' &&
          isDateInDashboardPeriod(tx.date, periodFilter, latestClosing, localTodayStr)
        ) {
          total += tx.amount;
        }
      });
    });
    return total;
  }, [data.khata, periodFilter, latestClosing, localTodayStr]);

  const periodExpensesList = useMemo(() => {
    return (data.expenses || []).filter(exp =>
      isDateInDashboardPeriod(exp.date, periodFilter, latestClosing, localTodayStr)
    );
  }, [data.expenses, periodFilter, latestClosing, localTodayStr]);

  // Direct, instant, high-performance real-time values (no animated lag or frame drops when switching tabs)
  const cashVal = cashDrawer.cashInHand;
  const profitVal = cashDrawer.realTimeNetProfit;
  const expensesVal = cashDrawer.totalExpenses;
  const purchasesVal = cashDrawer.totalSupplierPaid;
  const stockCostVal = cashDrawer.totalStockCostValue;

  // Filtered drill-down ledger
  const filteredLedger = useMemo(() => {
    return cashDrawer.ledger.filter(item => {
      const matchesSearch =
        item.title.toLowerCase().includes(ledgerSearch.toLowerCase()) ||
        (item.details && item.details.toLowerCase().includes(ledgerSearch.toLowerCase())) ||
        item.paymentMethod.toLowerCase().includes(ledgerSearch.toLowerCase());

      const isIn = item.cashIn > 0;
      const isOut = item.cashOut > 0;

      const matchesType =
        ledgerFilter === 'ALL' ? true : ledgerFilter === 'IN' ? isIn : isOut;

      const matchesCategory =
        ledgerTypeFilter === 'ALL'
          ? true
          : item.type === ledgerTypeFilter;

      return matchesSearch && matchesType && matchesCategory;
    });
  }, [cashDrawer.ledger, ledgerSearch, ledgerFilter, ledgerTypeFilter]);

  const openCashDrilldown = (
    typeFilter: 'ALL' | 'SALE' | 'KHATA_RECOVERY' | 'EXPENSE' | 'SUPPLIER_PAYMENT' = 'ALL',
    inOutFilter: 'ALL' | 'IN' | 'OUT' = 'ALL'
  ) => {
    setLedgerTypeFilter(typeFilter);
    setLedgerFilter(inOutFilter);
    setLedgerSearch('');
    setIsDrilldownOpen(true);
  };

  const openMetricDetail = (metric: 'profit' | 'expenses' | 'outflow' | 'stock' | 'credit') => {
    if (metric !== 'credit' && !canViewFinancials) {
      showToast('Restricted: Profit/expense/outflow/stock valuation details are currently restricted', 'warning');
      return;
    }
    setMetricDetailSearch('');
    setActiveMetricDetail(metric);
  };

  const logoSrc = data.settings.shopLogo || data.settings.logo;
  const isGraphEnabled = data.settings.showDashboardGraph !== false;

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {/* ======================================================== */}
      {/* PROMINENT 2FA SECURITY SETUP BANNER FOR UNVERIFIED ADMINS*/}
      {/* ======================================================== */}
      {is2faMissing && (
        <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-purple-900 rounded-2xl p-4 sm:p-5 text-white shadow-xl border border-indigo-700/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 animate-card-in">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-500/20 backdrop-blur-md rounded-xl border border-indigo-400/30 text-indigo-200 shrink-0">
              <ShieldCheck className="w-6 h-6 text-emerald-400" />
            </div>
            <div className="space-y-0.5">
              <h4 className="font-extrabold text-xs sm:text-base text-white flex flex-wrap items-center gap-2">
                <span>Setup your Authenticator app for enhanced security</span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[9px] sm:text-[10px] font-black uppercase tracking-wider">
                  Recommended
                </span>
              </h4>
              <p className="text-[11px] sm:text-xs text-indigo-200/90 font-medium leading-relaxed">
                Protect your store ledger and multi-device account using Google Authenticator, Authy, or Microsoft Authenticator.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIs2faModalOpen(true)}
            className="w-full sm:w-auto px-4 py-2.5 bg-emerald-400 hover:bg-emerald-300 active:scale-95 text-slate-950 font-black text-xs rounded-xl shadow-lg shadow-emerald-500/20 transition flex items-center justify-center gap-2 cursor-pointer shrink-0"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Setup Now</span>
          </button>
        </div>
      )}
      {/* ======================================================== */}
      {/* DASHBOARD PERIOD FILTER BAR (APPLIES TO ALL BOXES)       */}
      {/* ======================================================== */}
      <div className="ios-liquid-surface rounded-2xl p-2.5 sm:p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2 animate-liquid-in">
        <div className="flex items-center justify-between lg:justify-start gap-2 shrink-0 px-0.5">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-blue-50/90 border border-blue-200/70 text-blue-600 shrink-0">
              <CalendarCheck className="w-3.5 h-3.5" />
            </div>
            <span className="text-[11px] sm:text-xs font-extrabold text-slate-800 dark:text-white">
              Period:
            </span>
          </div>
          <span className="text-[10px] sm:text-[11px] font-bold px-2 py-0.5 rounded-lg bg-blue-50/90 text-blue-700 border border-blue-200/70">
            {periodLabel}
          </span>
        </div>

        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0 sm:flex-wrap">
          {(
            [
              { id: 'live', label: 'Live Drawer' },
              { id: 'today', label: 'Today' },
              { id: 'weekly', label: 'Weekly' },
              { id: 'monthly', label: 'Monthly' },
              { id: 'yearly', label: 'Yearly' },
              { id: 'date', label: 'Specific Date' },
              { id: 'all', label: 'All Time' },
            ] as const
          ).map(opt => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setPeriodMode(opt.id)}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-bold transition-all duration-200 cursor-pointer shrink-0 whitespace-nowrap ${
                periodMode === opt.id
                  ? 'theme-active-pill scale-[1.02]'
                  : 'ios-liquid-chip text-slate-700 dark:text-neutral-300'
              }`}
            >
              {opt.label}
            </button>
          ))}

          {periodMode === 'date' && (
            <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1 text-xs animate-fade-in">
              <input
                type="date"
                value={specificDate}
                onChange={e => setSpecificDate(e.target.value)}
                className="bg-transparent font-bold text-slate-800 outline-none cursor-pointer"
                title="From Date"
              />
              <span className="text-slate-400 font-bold">→</span>
              <input
                type="date"
                value={endDate}
                min={specificDate}
                onChange={e => setEndDate(e.target.value)}
                className="bg-transparent font-semibold text-slate-600 outline-none cursor-pointer"
                title="Optional End Date"
              />
              {endDate && (
                <button
                  type="button"
                  onClick={() => setEndDate('')}
                  className="text-slate-400 hover:text-rose-600 font-bold px-1 cursor-pointer"
                  title="Single date only"
                >
                  ×
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ======================================================== */}
      {/* CASH DRAWER & REAL-TIME BALANCES (SEPARATE INDIVIDUAL BOXES) */}
      {/* ======================================================== */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-1">
          <div className="flex items-center gap-2.5 min-w-0">
            {logoSrc ? (
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full overflow-hidden flex items-center justify-center shrink-0">
                <img
                  src={logoSrc}
                  alt={data.settings.shopName || 'Shop Logo'}
                  className="w-full h-full object-cover rounded-full"
                />
              </div>
            ) : (
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full brand-badge bg-blue-600 text-white flex items-center justify-center shrink-0">
                <Store className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-neutral-200 truncate">
                Cash Drawer &amp; Flow ({periodLabel})
              </h3>
              {data.settings.shopName && (
                <p className="text-[11px] text-slate-500 dark:text-neutral-400 font-semibold truncate">
                  {data.settings.shopName}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleShowBalance}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl ios-liquid-chip text-slate-700 text-xs font-bold transition cursor-pointer"
              title={showBalance ? 'Hide cash drawer balances' : 'Show cash drawer balances'}
            >
              {showBalance ? (
                <>
                  <Eye className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Hide Cash</span>
                </>
              ) : (
                <>
                  <EyeOff className="w-3.5 h-3.5 text-amber-600" />
                  <span>Show Cash</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => openCashDrilldown('ALL', 'ALL')}
              className="group inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-bold transition cursor-pointer shadow-sm shadow-blue-600/25 active:scale-95"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>Cash Ledger</span>
              <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-3.5">
          {/* BOX 1: CASH IN HAND (LIVE DRAWER) */}
          <div
            onClick={() => openCashDrilldown('ALL', 'ALL')}
            className="col-span-2 lg:col-span-1 dashboard-hero-card ios-liquid-hero ios-liquid-sheen-layer animate-card-in animate-stagger-1 rounded-xl sm:rounded-2xl p-3 sm:p-4 text-white border flex flex-col justify-between cursor-pointer group relative overflow-hidden"
            title="Click to view full Cash Ledger Drill-Down"
          >
            <div className="flex items-center justify-between mb-1.5 sm:mb-2 relative z-10">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 truncate">
                {periodMode === 'live' ? 'Cash In Hand (Live)' : `Drawer Cash (${periodLabel})`}
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-white/15 backdrop-blur-md border border-white/20 text-emerald-300 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-300">
                <Wallet className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div className="relative z-10">
              <h2
                className={`kpi-num text-lg sm:text-xl font-black tabular-nums tracking-tight truncate ${
                  cashVal < 0 ? 'text-rose-400' : 'text-white'
                }`}
              >
                {data.settings.currency} {showBalance ? cashVal.toLocaleString() : '••••••'}
              </h2>
              <p className="text-[10px] text-emerald-300/90 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                <span>View Cash Ledger</span>
                <ArrowRight className="w-3 h-3" />
              </p>
            </div>
          </div>

          {/* BOX 2: (+) CASH SALES */}
          <div
            onClick={() => openCashDrilldown('SALE', 'IN')}
            className="dashboard-metric-card ios-liquid-tile metric-profit animate-card-in animate-stagger-2 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Cash Sales"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 truncate">
                (+) Cash Sales
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-300">
                <ArrowUpRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <h3 className="kpi-num text-sm sm:text-xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums tracking-tight truncate">
                +{data.settings.currency} {showBalance ? cashDrawer.cashSales.toLocaleString() : '••••••'}
              </h3>
              <p className="text-[10px] text-emerald-600/80 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                <span>Cash Inflow</span>
                <ArrowRight className="w-3 h-3" />
              </p>
            </div>
          </div>

          {/* BOX 3: (+) KHATA RECOVERIES */}
          <div
            onClick={() => openCashDrilldown('KHATA_RECOVERY', 'IN')}
            className="dashboard-metric-card ios-liquid-tile metric-stock animate-card-in animate-stagger-3 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Khata Recoveries"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 truncate">
                (+) Recoveries
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-300">
                <UserPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <h3 className="kpi-num text-sm sm:text-xl font-black text-blue-600 dark:text-blue-400 tabular-nums tracking-tight truncate">
                +{data.settings.currency} {showBalance ? cashDrawer.khataRecoveriesCash.toLocaleString() : '••••••'}
              </h3>
              <p className="text-[10px] text-blue-600/80 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                <span>Khata Receipts</span>
                <ArrowRight className="w-3 h-3" />
              </p>
            </div>
          </div>

          {/* BOX 4: (-) CASH EXPENSES */}
          <div
            onClick={() => openCashDrilldown('EXPENSE', 'OUT')}
            className="dashboard-metric-card ios-liquid-tile metric-expense animate-card-in animate-stagger-4 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Cash Expenses"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 truncate">
                (-) Expenses
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-300">
                <ArrowDownRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <h3 className="kpi-num text-sm sm:text-xl font-black text-rose-600 dark:text-rose-400 tabular-nums tracking-tight truncate">
                -{data.settings.currency} {showBalance ? cashDrawer.cashExpenses.toLocaleString() : '••••••'}
              </h3>
              <p className="text-[10px] text-rose-600/80 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                <span>Cash Paid Out</span>
                <ArrowRight className="w-3 h-3" />
              </p>
            </div>
          </div>

          {/* BOX 5: (-) SUPPLIER PAID */}
          <div
            onClick={() => openCashDrilldown('SUPPLIER_PAYMENT', 'OUT')}
            className="dashboard-metric-card ios-liquid-tile metric-purchase animate-card-in animate-stagger-5 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Supplier Cash Payments"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 truncate">
                (-) Supplier Paid
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform duration-300">
                <Truck className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <h3 className="kpi-num text-sm sm:text-xl font-black text-amber-600 dark:text-amber-400 tabular-nums tracking-tight truncate">
                -{data.settings.currency} {showBalance ? cashDrawer.supplierPaidCash.toLocaleString() : '••••••'}
              </h3>
              <p className="text-[10px] text-amber-600/90 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                <span>Party Payouts</span>
                <ArrowRight className="w-3 h-3" />
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* ======================================================== */}
      {/* 5 PRIMARY METRICS: Profit, Expense, Outflow, Stock, Credit */}
      {/* (With its OWN INDEPENDENT Eye Hide / Unhide Toggle)      */}
      {/* ======================================================== */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-blue-600"></span>
            <h3 className="text-[11px] sm:text-xs font-black uppercase tracking-wider text-slate-700 dark:text-neutral-200">
              Store Performance & Metrics
            </h3>
          </div>

          {/* Independent Eye toggle specifically for the bottom boxes */}
          <button
            type="button"
            onClick={toggleShowBottomMetrics}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl ios-liquid-chip text-slate-700 text-[11px] sm:text-xs font-bold transition cursor-pointer"
            title={showBottomMetrics ? 'Hide performance figures' : 'Unhide performance figures'}
          >
            {showBottomMetrics ? (
              <>
                <Eye className="w-3.5 h-3.5 text-emerald-600" />
                <span>Hide</span>
              </>
            ) : (
              <>
                <EyeOff className="w-3.5 h-3.5 text-amber-600" />
                <span>Show</span>
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-3.5">
          {/* 1. REAL-TIME NET PROFIT */}
          <div
            onClick={() => openMetricDetail('profit')}
            className="dashboard-metric-card ios-liquid-tile metric-profit animate-card-in animate-stagger-2 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view complete Profit & Sales Margin breakdown"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 flex items-center gap-1 line-clamp-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
                <span className="truncate">Net Profit</span>
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold shrink-0 group-hover:scale-110 transition-transform duration-300">
                <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              {!canViewFinancials ? (
                <span className="text-xs font-bold text-slate-400 dark:text-neutral-500 flex items-center gap-1 py-0.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" /> Restricted
                </span>
              ) : (
                <>
                  <h3
                    className={`kpi-num text-sm sm:text-xl font-black tabular-nums tracking-tight truncate ${
                      profitVal >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {data.settings.currency} {showBottomMetrics ? profitVal.toLocaleString() : '••••••'}
                  </h3>
                  <p className="text-[10px] text-emerald-600/80 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                    <span>All Details</span>
                    <ArrowRight className="w-3 h-3" />
                  </p>
                </>
              )}
            </div>
          </div>

          {/* 2. PERIOD EXPENSES */}
          <div
            onClick={() => openMetricDetail('expenses')}
            className="dashboard-metric-card ios-liquid-tile metric-expense animate-card-in animate-stagger-3 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all recorded expenses & breakdown"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 flex items-center gap-1 line-clamp-1">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"></span>
                <span className="truncate">Expenses</span>
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center font-bold shrink-0 group-hover:scale-110 transition-transform duration-300">
                <Receipt className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              {!canViewFinancials ? (
                <span className="text-xs font-bold text-slate-400 dark:text-neutral-500 flex items-center gap-1 py-0.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" /> Restricted
                </span>
              ) : (
                <>
                  <h3 className="kpi-num text-sm sm:text-xl font-black text-slate-900 dark:text-white tabular-nums tracking-tight truncate">
                    {data.settings.currency} {showBottomMetrics ? expensesVal.toLocaleString() : '••••••'}
                  </h3>
                  <p className="text-[10px] text-rose-600/80 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                    <span>Details ({periodExpensesList.length})</span>
                    <ArrowRight className="w-3 h-3" />
                  </p>
                </>
              )}
            </div>
          </div>

          {/* 3. SUPPLIER PURCHASES */}
          <div
            onClick={() => openMetricDetail('outflow')}
            className="dashboard-metric-card ios-liquid-tile metric-purchase animate-card-in animate-stagger-4 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Supplier Outflow & Purchase Bills"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 flex items-center gap-1 line-clamp-1">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"></span>
                <span className="truncate">Outflow</span>
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold shrink-0 group-hover:scale-110 transition-transform duration-300">
                <ShoppingBag className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              {!canViewFinancials ? (
                <span className="text-xs font-bold text-slate-400 dark:text-neutral-500 flex items-center gap-1 py-0.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" /> Restricted
                </span>
              ) : (
                <>
                  <h3 className="kpi-num text-sm sm:text-xl font-black text-slate-900 dark:text-white tabular-nums tracking-tight truncate">
                    {data.settings.currency} {showBottomMetrics ? purchasesVal.toLocaleString() : '••••••'}
                  </h3>
                  <p className="text-[10px] text-amber-600/90 font-bold mt-0.5 flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                    <span>All Details</span>
                    <ArrowRight className="w-3 h-3" />
                  </p>
                </>
              )}
            </div>
          </div>

          {/* 4. TOTAL STOCK VALUE */}
          <div
            onClick={() => openMetricDetail('stock')}
            className="dashboard-metric-card ios-liquid-tile metric-stock animate-card-in animate-stagger-5 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view complete Inventory Stock Asset valuation"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 flex items-center gap-1 line-clamp-1">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0"></span>
                <span className="truncate">Stock Asset</span>
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold shrink-0 group-hover:scale-110 transition-transform duration-300">
                <Layers className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              {!canViewFinancials ? (
                <span className="text-xs font-bold text-slate-400 dark:text-neutral-500 flex items-center gap-1 py-0.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" /> Restricted
                </span>
              ) : (
                <h3 className="kpi-num text-sm sm:text-xl font-black text-slate-900 dark:text-white tabular-nums tracking-tight truncate">
                  {data.settings.currency} {showBottomMetrics ? stockCostVal.toLocaleString() : '••••••'}
                </h3>
              )}
              <p className="text-[10px] text-blue-600/80 dark:text-neutral-400 mt-0.5 font-bold flex items-center justify-between truncate group-hover:translate-x-0.5 transition-transform">
                <span>{totalInStockUnits} units</span>
                {canViewFinancials && <ArrowRight className="w-3 h-3 shrink-0" />}
              </p>
            </div>
          </div>

          {/* 5. PERIOD CREDIT (UDHAR) GIVEN */}
          <div
            onClick={() => openMetricDetail('credit')}
            className="dashboard-metric-card ios-liquid-tile metric-credit animate-card-in animate-stagger-6 col-span-2 lg:col-span-1 rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between cursor-pointer group"
            title="Click to view all Credit & Khata details"
          >
            <div className="flex items-center justify-between mb-1 sm:mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 flex items-center gap-1 line-clamp-1">
                <span className="w-1.5 h-1.5 rounded-full bg-orange-500 shrink-0"></span>
                <span className="truncate">Credit Issued</span>
              </span>
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-orange-50 dark:bg-orange-950/60 text-orange-600 dark:text-orange-400 flex items-center justify-center font-bold shrink-0 group-hover:scale-110 transition-transform duration-300">
                <Banknote className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <h3 className="kpi-num text-sm sm:text-xl font-black text-slate-900 dark:text-white tabular-nums tracking-tight truncate">
                {data.settings.currency} {showBottomMetrics ? periodCreditIssued.toLocaleString() : '••••••'}
              </h3>
              <p className="text-[10px] text-orange-600/90 dark:text-neutral-400 mt-0.5 font-bold flex items-center justify-between truncate group-hover:translate-x-0.5 transition-transform">
                <span>All Details ({periodLabel})</span>
                <ArrowRight className="w-3 h-3 shrink-0" />
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* ======================================================== */}
      {/* FINANCIAL CHART (Controlled by Settings -> Show Graph)   */}
      {/* ======================================================== */}
      {isGraphEnabled && <FinancialChart data={data} />}

      {/* ======================================================== */}
      {/* BOTTOM SECTION: LOW STOCK ALERTS (Shortcuts removed)     */}
      {/* ======================================================== */}
      <div className="w-full animate-card-in animate-stagger-5">
        {/* Low Stock Alerts */}
        <div className="ios-liquid-surface rounded-2xl p-3.5 sm:p-4.5 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100/80 dark:border-neutral-900 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 rounded-xl">
                <AlertCircle className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-extrabold text-slate-900 dark:text-white text-sm flex items-center gap-2">
                  <span>Low Stock Warning</span>
                  {lowStockItems.length > 0 && (
                    <span className="px-2 py-0.5 bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-300 text-[10px] font-black rounded-full border border-rose-200 dark:border-rose-900/40">
                      {lowStockItems.length} ALERT{lowStockItems.length > 1 ? 'S' : ''}
                    </span>
                  )}
                </h4>
                <p className="text-[11px] text-slate-400 dark:text-neutral-500">
                  Products with {threshold} or fewer units remaining
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onSwitchTab('inventory')}
              className="group text-xs text-blue-600 dark:text-blue-400 font-bold hover:underline flex items-center gap-1 cursor-pointer transition"
            >
              <span>Open Inventory</span>
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>

          {lowStockItems.length === 0 ? (
            <div className="text-center py-6 text-slate-400 text-xs space-y-1">
              <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500 mb-1" />
              <p className="font-bold text-slate-700 dark:text-neutral-300">Stock Levels Healthy</p>
              <p className="text-[11px] text-slate-400 dark:text-neutral-500">
                All inventory items have more than {threshold} available units
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto pr-1">
              {lowStockItems.map(item => (
                <div
                  key={item.id}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-rose-50/60 dark:bg-neutral-950 border border-rose-100 dark:border-neutral-900 hover:border-rose-300 dark:hover:border-rose-800/70 hover:-translate-y-0.5 transition-all duration-200 text-xs shadow-none"
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <p className="font-bold text-slate-900 dark:text-white truncate">{item.name}</p>
                    <p className="text-[10px] text-slate-500 dark:text-neutral-400 truncate">
                      {item.category} {item.imei && `• IMEI: ${item.imei}`}
                    </p>
                  </div>
                  <span className="font-black text-rose-700 dark:text-rose-400 bg-white dark:bg-black border border-rose-200 dark:border-neutral-800 px-2 py-0.5 rounded-lg text-xs tabular-nums shrink-0 shadow-none">
                    {item.qty} Left
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ======================================================== */}
      {/* FULL-SCREEN CASH DRILL-DOWN LEDGER VIEW (Portaled)        */}
      {/* ======================================================== */}
      {isDrilldownOpen && (() => {
        const cashDrilldownContent = (
          <div className="fixed inset-0 z-50 h-[100dvh] bg-slate-50 flex flex-col overflow-hidden animate-tab-enter">
            {/* Pinned Top Header */}
            <div className="app-fullscreen-modal-header shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 pt-[calc(env(safe-area-inset-top,0px)+0.65rem)] sm:pt-3 pb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setIsDrilldownOpen(false)}
                  className="w-9 h-9 rounded-full hover:bg-slate-100 text-slate-700 flex items-center justify-center transition cursor-pointer shrink-0"
                  aria-label="Back to Dashboard"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight truncate">
                    Cash Drawer Ledger
                  </h2>
                  <p className="text-[11px] text-slate-500 truncate">
                    {periodLabel} · {filteredLedger.length} entries
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setIsDrilldownOpen(false);
                  onSwitchTab('dailyClosing');
                }}
                className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
              >
                <Calculator className="w-3.5 h-3.5 text-emerald-700" />
                <span className="hidden sm:inline">Daily Closing</span>
              </button>
            </div>

            {/* Compact Single-Strip Balances Summary */}
            <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100">
              <div className="px-3 py-2">
                <span className="text-[10px] text-slate-500 block font-semibold">Cash In Hand</span>
                <span className={`text-sm font-extrabold tabular-nums ${cashDrawer.cashInHand < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {data.settings.currency} {cashDrawer.cashInHand.toLocaleString()}
                </span>
              </div>
              <div className="px-3 py-2">
                <span className="text-[10px] text-slate-500 block font-semibold">Cash Sales (+)</span>
                <span className="text-sm font-extrabold tabular-nums text-emerald-600">
                  +{data.settings.currency} {cashDrawer.cashSales.toLocaleString()}
                </span>
              </div>
              <div className="px-3 py-2">
                <span className="text-[10px] text-slate-500 block font-semibold">Recoveries (+)</span>
                <span className="text-sm font-extrabold tabular-nums text-blue-600">
                  +{data.settings.currency} {cashDrawer.khataRecoveriesCash.toLocaleString()}
                </span>
              </div>
              <div className="px-3 py-2">
                <span className="text-[10px] text-slate-500 block font-semibold">Outflow (Exp + Sup)</span>
                <span className="text-sm font-extrabold tabular-nums text-rose-600">
                  -{data.settings.currency} {(cashDrawer.cashExpenses + cashDrawer.supplierPaidCash).toLocaleString()}
                </span>
              </div>
            </div>

            {/* Compact Filter & Search Bar */}
            <div className="shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 py-2 space-y-2">
              <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
                {(
                  [
                    { id: 'ALL', label: 'All Types' },
                    { id: 'SALE', label: 'Cash Sales' },
                    { id: 'KHATA_RECOVERY', label: 'Recoveries' },
                    { id: 'EXPENSE', label: 'Expenses' },
                    { id: 'SUPPLIER_PAYMENT', label: 'Supplier Paid' },
                  ] as const
                ).map(cat => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setLedgerTypeFilter(cat.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                      ledgerTypeFilter === cat.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
                <div className="flex bg-slate-100 p-0.5 rounded-lg text-[11px] font-bold w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setLedgerFilter('ALL')}
                    className={`flex-1 sm:flex-none px-3 py-1 rounded-md transition cursor-pointer ${
                      ledgerFilter === 'ALL' ? 'bg-white text-blue-600 shadow-2xs' : 'text-slate-600'
                    }`}
                  >
                    All ({cashDrawer.ledger.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setLedgerFilter('IN')}
                    className={`flex-1 sm:flex-none px-3 py-1 rounded-md transition cursor-pointer ${
                      ledgerFilter === 'IN' ? 'bg-white text-emerald-600 shadow-2xs' : 'text-slate-600'
                    }`}
                  >
                    Inflow (+)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLedgerFilter('OUT')}
                    className={`flex-1 sm:flex-none px-3 py-1 rounded-md transition cursor-pointer ${
                      ledgerFilter === 'OUT' ? 'bg-white text-rose-600 shadow-2xs' : 'text-slate-600'
                    }`}
                  >
                    Outflow (-)
                  </button>
                </div>

                <div className="relative w-full sm:w-64 shrink-0">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Filter transactions..."
                    value={ledgerSearch}
                    onChange={e => setLedgerSearch(e.target.value)}
                    className="compact-mobile-input w-full h-8 pl-8 pr-7 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium focus:outline-none focus:border-blue-500"
                  />
                  {ledgerSearch && (
                    <button
                      type="button"
                      onClick={() => setLedgerSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Full-Height Scrollable Table */}
            <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto text-xs">
                <table className="w-full text-left min-w-[540px] lg:min-w-0">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                    <tr>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Description</th>
                      <th className="py-2 px-3">Category</th>
                      <th className="py-2 px-3 text-right">Inflow (+)</th>
                      <th className="py-2 px-3 text-right">Outflow (-)</th>
                      <th className="py-2 px-3 text-right">Running Cash</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredLedger.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-slate-400">
                          No transactions recorded in this view
                        </td>
                      </tr>
                    ) : (
                      filteredLedger.map(item => (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                            {new Date(item.date).toLocaleDateString()}
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-bold text-slate-900">{item.title}</div>
                            {item.details && (
                              <div className="text-[10.5px] text-slate-500">{item.details}</div>
                            )}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            <span
                              className={`text-[11px] font-bold ${
                                item.type === 'SALE'
                                  ? 'text-emerald-700'
                                  : item.type === 'KHATA_RECOVERY'
                                  ? 'text-blue-700'
                                  : item.type === 'EXPENSE'
                                  ? 'text-rose-700'
                                  : item.type === 'SUPPLIER_PAYMENT'
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {item.type.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right font-bold tabular-nums text-emerald-600">
                            {item.cashIn > 0
                              ? `+${data.settings.currency} ${item.cashIn.toLocaleString()}`
                              : '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-bold tabular-nums text-rose-600">
                            {item.cashOut > 0
                              ? `-${data.settings.currency} ${item.cashOut.toLocaleString()}`
                              : '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-extrabold tabular-nums text-slate-900">
                            {data.settings.currency} {item.runningCashBalance.toLocaleString()}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );

        return typeof document !== 'undefined'
          ? createPortal(cashDrilldownContent, document.body)
          : cashDrilldownContent;
      })()}

      {/* ======================================================== */}
      {/* FULL-SCREEN CLICKABLE METRIC DETAIL VIEW (Portaled)      */}
      {/* ======================================================== */}
      {activeMetricDetail && (() => {
        const cur = data.settings.currency;
        const q = metricDetailSearch.trim().toLowerCase();
        const isoToday = localTodayStr;

        const completedSales = (data.sales || []).filter(
          s => s.status !== 'CANCELLED' && isDateInDashboardPeriod(s.date, periodFilter, latestClosing, isoToday)
        );
        const periodReturns = (data.salesReturns || []).filter(
          r => isDateInDashboardPeriod(r.returnDate, periodFilter, latestClosing, isoToday)
        );
        const rawSalesRev = completedSales.reduce((sum, s) => sum + (s.grandTotal || 0), 0);
        const rawSalesCogs = completedSales.reduce((sum, s) => sum + (s.totalCost || 0), 0);
        const totalRefundsInPeriod = periodReturns.reduce((sum, r) => sum + (Number(r.totalRefundAmount) || 0), 0);
        const totalCostReversedInPeriod = periodReturns.reduce((sum, r) => sum + (Number(r.totalCostReversed) || 0), 0);
        const totalSalesRev = Math.max(0, rawSalesRev - totalRefundsInPeriod);
        const totalSalesCogs = Math.max(0, rawSalesCogs - totalCostReversedInPeriod);
        const grossProfitSum = Math.max(0, totalSalesRev - totalSalesCogs);
        const totalStockSaleValue = (data.inventory || []).reduce(
          (sum, i) => sum + getInventoryItemValuation(i).retailValue,
          0
        );

        const activePurchases = (data.supplierPurchases || []).filter(
          p => p.status !== 'REVERSED' && isDateInDashboardPeriod(p.date, periodFilter, latestClosing, isoToday)
        );
        const totalBilledPurchases = activePurchases.reduce((sum, p) => sum + (p.totalAmount || 0), 0);
        const totalPurchaseDue = activePurchases.reduce((sum, p) => sum + Math.max(0, (p.totalAmount || 0) - (p.paidAmount || 0)), 0);

        const periodCreditEntries: Array<{ customerName: string; phone?: string; date: string; note?: string; amount: number }> = [];
        (data.khata || []).forEach(cust => {
          (cust.history || []).forEach(tx => {
            if (
              tx.type === 'credit' &&
              isDateInDashboardPeriod(tx.date, periodFilter, latestClosing, isoToday)
            ) {
              periodCreditEntries.push({
                customerName: cust.name,
                phone: cust.phone,
                date: tx.date,
                note: tx.note,
                amount: tx.amount,
              });
            }
          });
        });
        periodCreditEntries.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        const totalAllKhataBalance = (data.khata || []).reduce((sum, k) => sum + Math.max(0, k.balance || 0), 0);

        const titleMap: Record<'profit' | 'expenses' | 'outflow' | 'stock' | 'credit', { title: string; tab: string; tabLabel: string }> = {
          profit: {
            title: `Net Profit (${periodLabel})`,
            tab: 'reports',
            tabLabel: 'Full Reports',
          },
          expenses: {
            title: `Shop Expenses (${periodLabel})`,
            tab: 'expenses',
            tabLabel: 'Expenses Tab',
          },
          outflow: {
            title: `Supplier Outflow (${periodLabel})`,
            tab: 'purchases',
            tabLabel: 'Purchases Tab',
          },
          stock: {
            title: 'Stock Asset Valuation',
            tab: 'inventory',
            tabLabel: 'Inventory Tab',
          },
          credit: {
            title: `Credit Issued (${periodLabel})`,
            tab: 'khata',
            tabLabel: 'Khata Tab',
          },
        };
        const meta = titleMap[activeMetricDetail];
        const metricTabs: Array<{ id: 'profit' | 'expenses' | 'outflow' | 'stock' | 'credit'; label: string }> =
          data.currentRole === 'salesman'
            ? [{ id: 'credit', label: 'Credit Issued' }]
            : [
                { id: 'profit', label: 'Net Profit' },
                { id: 'expenses', label: 'Expenses' },
                { id: 'outflow', label: 'Outflow' },
                { id: 'stock', label: 'Stock Asset' },
                { id: 'credit', label: 'Credit Issued' },
              ];

        const metricDetailContent = (
          <div className="fixed inset-0 z-50 h-[100dvh] bg-slate-50 flex flex-col overflow-hidden animate-tab-enter">
            {/* Pinned Top Header */}
            <div className="app-fullscreen-modal-header shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 pt-[calc(env(safe-area-inset-top,0px)+0.65rem)] sm:pt-3 pb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveMetricDetail(null)}
                  className="w-9 h-9 rounded-full hover:bg-slate-100 text-slate-700 flex items-center justify-center transition cursor-pointer shrink-0"
                  aria-label="Back to Dashboard"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight truncate">
                    {meta.title}
                  </h2>
                  <p className="text-[11px] text-slate-500 truncate">
                    {data.settings.shopName} · {periodLabel}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const targetTab = meta.tab;
                  setActiveMetricDetail(null);
                  onSwitchTab(targetTab);
                }}
                className="h-8 px-3 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <span>{meta.tabLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Switcher & Compact Search Bar */}
            <div className="shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
                {metricTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setMetricDetailSearch('');
                      setActiveMetricDetail(tab.id);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                      activeMetricDetail === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64 shrink-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={metricDetailSearch}
                  onChange={e => setMetricDetailSearch(e.target.value)}
                  placeholder="Search records..."
                  className="compact-mobile-input w-full h-8 pl-8 pr-7 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium focus:outline-none focus:border-blue-500"
                />
                {metricDetailSearch && (
                  <button
                    type="button"
                    onClick={() => setMetricDetailSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Compact Summary Strip per Metric */}
            {activeMetricDetail === 'profit' && (
              <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100">
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Sales Revenue</span>
                  <span className="font-extrabold text-slate-900 tabular-nums text-sm">{cur} {totalSalesRev.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">COGS</span>
                  <span className="font-extrabold text-amber-700 tabular-nums text-sm">-{cur} {totalSalesCogs.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Gross − Expenses</span>
                  <span className="font-extrabold text-rose-700 tabular-nums text-sm">
                    {cur} {grossProfitSum.toLocaleString()} − {cur} {expensesVal.toLocaleString()}
                  </span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Net Profit</span>
                  <span className={`font-extrabold tabular-nums text-sm ${profitVal >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {cur} {profitVal.toLocaleString()}
                  </span>
                </div>
              </div>
            )}

            {activeMetricDetail === 'expenses' && (
              <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-2 divide-x divide-slate-100">
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Total Expenses ({periodLabel})</span>
                  <span className="font-extrabold text-rose-600 tabular-nums text-sm">{cur} {expensesVal.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Entries</span>
                  <span className="font-extrabold text-slate-900 tabular-nums text-sm">{periodExpensesList.length}</span>
                </div>
              </div>
            )}

            {activeMetricDetail === 'outflow' && (
              <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-3 divide-x divide-slate-100">
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Billed Purchases</span>
                  <span className="font-extrabold text-slate-900 tabular-nums text-sm">{cur} {totalBilledPurchases.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Paid Outflow</span>
                  <span className="font-extrabold text-amber-700 tabular-nums text-sm">{cur} {purchasesVal.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Payable Due</span>
                  <span className="font-extrabold text-rose-600 tabular-nums text-sm">{cur} {totalPurchaseDue.toLocaleString()}</span>
                </div>
              </div>
            )}

            {activeMetricDetail === 'stock' && (
              <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-3 divide-x divide-slate-100">
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Cost Asset ({totalInStockUnits} pcs)</span>
                  <span className="font-extrabold text-blue-700 tabular-nums text-sm">{cur} {stockCostVal.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Retail Value</span>
                  <span className="font-extrabold text-emerald-700 tabular-nums text-sm">{cur} {totalStockSaleValue.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Active Products</span>
                  <span className="font-extrabold text-slate-900 tabular-nums text-sm">{(data.inventory || []).filter(i => i.status !== 'ARCHIVED').length}</span>
                </div>
              </div>
            )}

            {activeMetricDetail === 'credit' && (
              <div className="shrink-0 bg-white border-b border-slate-200 grid grid-cols-3 divide-x divide-slate-100">
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Issued ({periodLabel})</span>
                  <span className="font-extrabold text-orange-700 tabular-nums text-sm">{cur} {periodCreditIssued.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Total Receivable</span>
                  <span className="font-extrabold text-rose-600 tabular-nums text-sm">{cur} {totalAllKhataBalance.toLocaleString()}</span>
                </div>
                <div className="px-3 py-2">
                  <span className="text-[10px] text-slate-500 block font-semibold">Credit Entries</span>
                  <span className="font-extrabold text-slate-900 tabular-nums text-sm">{periodCreditEntries.length}</span>
                </div>
              </div>
            )}

            {/* Main Scrollable Table Area */}
            <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] text-xs">
              {activeMetricDetail === 'profit' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[540px] text-left border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Date / Inv #</th>
                        <th className="py-2 px-3">Customer &amp; Items</th>
                        <th className="py-2 px-3 text-right">Sale</th>
                        <th className="py-2 px-3 text-right">Cost</th>
                        <th className="py-2 px-3 text-right">Profit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {completedSales
                        .filter(s =>
                          !q ||
                          s.invNo.toLowerCase().includes(q) ||
                          s.custName.toLowerCase().includes(q) ||
                          s.items.some(it => it.name.toLowerCase().includes(q))
                        )
                        .map(s => {
                          const eff = getEffectiveSaleFigures(s);
                          return (
                            <tr key={s.invNo} className={`hover:bg-slate-50 ${eff.isFullReturn ? 'bg-rose-50/40 opacity-80' : ''}`}>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span className="font-bold text-slate-900">#{s.invNo}</span>
                                {eff.isFullReturn && (
                                  <span className="ml-1.5 text-[10px] font-bold text-rose-700">· Returned</span>
                                )}
                                {eff.isPartialReturn && (
                                  <span className="ml-1.5 text-[10px] font-bold text-amber-700">· Part Ret</span>
                                )}
                                <span className="block text-[10px] text-slate-400 tabular-nums">{new Date(s.date).toLocaleDateString()}</span>
                              </td>
                              <td className="py-2 px-3">
                                <span className="font-semibold text-slate-800">{s.custName}</span>
                                <span className="block text-[10.5px] text-slate-400">
                                  {s.items.map(it => `${it.name} x${it.qty}${it.returnedQty ? ` (Ret:${it.returnedQty})` : ''}`).join(', ')}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold">
                                {cur} {eff.revenue.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums text-slate-500">
                                {cur} {eff.cost.toLocaleString()}
                              </td>
                              <td className={`py-2 px-3 text-right tabular-nums font-extrabold ${eff.isFullReturn ? 'text-slate-400' : eff.profit >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                {cur} {eff.profit.toLocaleString()}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}

              {activeMetricDetail === 'expenses' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[480px] text-left border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Description</th>
                        <th className="py-2 px-3">Category</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {periodExpensesList
                        .filter(e =>
                          !q ||
                          e.description.toLowerCase().includes(q) ||
                          e.category.toLowerCase().includes(q)
                        )
                        .map(exp => (
                          <tr key={exp.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 whitespace-nowrap text-slate-500 tabular-nums">{new Date(exp.date).toLocaleDateString()}</td>
                            <td className="py-2 px-3 font-bold text-slate-900">{exp.description}</td>
                            <td className="py-2 px-3 text-rose-700 font-semibold">{exp.category}</td>
                            <td className="py-2 px-3 text-right tabular-nums font-extrabold text-rose-600">
                              {cur} {exp.amount.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      {periodExpensesList.length === 0 && (
                        <tr><td colSpan={4} className="py-8 text-center text-slate-400">No expenses recorded for {periodLabel}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {activeMetricDetail === 'outflow' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Date / Bill #</th>
                        <th className="py-2 px-3">Supplier / Party</th>
                        <th className="py-2 px-3 text-right">Bill Total</th>
                        <th className="py-2 px-3 text-right">Paid</th>
                        <th className="py-2 px-3 text-right">Due</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activePurchases
                        .filter(p =>
                          !q ||
                          p.partyName.toLowerCase().includes(q) ||
                          p.billNo.toLowerCase().includes(q) ||
                          p.items.some(it => it.name.toLowerCase().includes(q))
                        )
                        .map(p => (
                          <tr key={p.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 whitespace-nowrap">
                              <span className="font-bold text-slate-900 block">#{p.billNo}</span>
                              <span className="text-[10px] text-slate-400 tabular-nums">{new Date(p.date).toLocaleDateString()}</span>
                            </td>
                            <td className="py-2 px-3">
                              <span className="font-semibold text-slate-800">{p.partyName}</span>
                              <span className="block text-[10px] text-slate-400">{p.items.length} item(s)</span>
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums font-bold">{cur} {p.totalAmount.toLocaleString()}</td>
                            <td className="py-2 px-3 text-right tabular-nums font-bold text-amber-700">{cur} {p.paidAmount.toLocaleString()}</td>
                            <td className="py-2 px-3 text-right tabular-nums font-bold text-rose-600">
                              {cur} {Math.max(0, p.totalAmount - p.paidAmount).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeMetricDetail === 'stock' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[540px] text-left border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Product</th>
                        <th className="py-2 px-3">Category</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                        <th className="py-2 px-3 text-right">Unit Cost</th>
                        <th className="py-2 px-3 text-right">Stock Cost Asset</th>
                        <th className="py-2 px-3 text-right">Retail Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.inventory || [])
                        .filter(i =>
                          i.status !== 'ARCHIVED' &&
                          (!q || i.name.toLowerCase().includes(q) || i.category.toLowerCase().includes(q))
                        )
                        .sort((a, b) => getInventoryItemValuation(b).costValue - getInventoryItemValuation(a).costValue)
                        .map(item => {
                          const val = getInventoryItemValuation(item);
                          return (
                            <tr key={item.id} className="hover:bg-slate-50">
                              <td className="py-2 px-3 font-bold text-slate-900">{item.name}</td>
                              <td className="py-2 px-3 text-slate-600">{item.category}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold">{item.qty}</td>
                              <td className="py-2 px-3 text-right tabular-nums text-slate-500">{cur} {item.costPrice.toLocaleString()}</td>
                              <td className="py-2 px-3 text-right tabular-nums font-extrabold text-blue-700">
                                {cur} {val.costValue.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums font-bold text-emerald-700">
                                {cur} {val.retailValue.toLocaleString()}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}

              {activeMetricDetail === 'credit' && (
                <div className="space-y-3">
                  <div>
                    <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider mb-1.5">
                      Credit Entries · {periodLabel} ({periodCreditEntries.length})
                    </h4>
                    <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full min-w-[480px] text-left border-collapse">
                        <thead className="bg-orange-50/70 border-b border-slate-200 text-[10px] font-bold text-orange-900 uppercase">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Customer</th>
                            <th className="py-2 px-3">Details / Note</th>
                            <th className="py-2 px-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {periodCreditEntries
                            .filter(e => !q || e.customerName.toLowerCase().includes(q) || (e.note || '').toLowerCase().includes(q))
                            .map((entry, idx) => (
                              <tr key={idx}>
                                <td className="py-2 px-3 text-slate-500 whitespace-nowrap tabular-nums">{new Date(entry.date).toLocaleDateString()}</td>
                                <td className="py-2 px-3 font-bold text-slate-900">
                                  {entry.customerName} {entry.phone ? `(${entry.phone})` : ''}
                                </td>
                                <td className="py-2 px-3 text-slate-600">{entry.note || 'Credit Purchase'}</td>
                                <td className="py-2 px-3 text-right tabular-nums font-extrabold text-orange-700">
                                  {cur} {entry.amount.toLocaleString()}
                                </td>
                              </tr>
                            ))}
                          {periodCreditEntries.length === 0 && (
                            <tr><td colSpan={4} className="py-4 text-center text-slate-400">No credit issued for {periodLabel}</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <h4 className="font-extrabold text-slate-800 text-[11px] uppercase tracking-wider mb-1.5">
                      All Outstanding Customer Khata Balances
                    </h4>
                    <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full min-w-[400px] text-left border-collapse">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase">
                          <tr>
                            <th className="py-2 px-3">Customer</th>
                            <th className="py-2 px-3">Phone</th>
                            <th className="py-2 px-3 text-right">Outstanding Balance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(data.khata || [])
                            .filter(k => k.balance > 0 && (!q || k.name.toLowerCase().includes(q) || (k.phone || '').includes(q)))
                            .sort((a, b) => b.balance - a.balance)
                            .map(k => (
                              <tr key={k.id}>
                                <td className="py-2 px-3 font-bold text-slate-900">{k.name}</td>
                                <td className="py-2 px-3 text-slate-600 tabular-nums">{k.phone || '-'}</td>
                                <td className="py-2 px-3 text-right tabular-nums font-extrabold text-rose-600">
                                  {cur} {k.balance.toLocaleString()}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        );

        return typeof document !== 'undefined'
          ? createPortal(metricDetailContent, document.body)
          : metricDetailContent;
      })()}

      {/* TOTP 2FA Setup Modal from Dashboard Banner */}
      <TotpSetupModal
        isOpen={is2faModalOpen}
        onClose={() => setIs2faModalOpen(false)}
        adminEmail={currentUser?.email || 'admin@fmzpos.com'}
        existingSecret={currentUser?.totpSecret}
        onVerifySuccess={(newSecret) => {
          if (currentUser) {
            const updatedUser = {
              ...currentUser,
              totpSecret: newSecret,
              is2faEnabled: true,
            };
            saveUserToFirestore(updatedUser, updatedUser.storeId);
            if (data.users) {
              data.users = data.users.map(u => u.id === updatedUser.id ? updatedUser : u);
            }
            data.currentUser = updatedUser;
          }
          showToast('Authenticator 2FA successfully configured & locked in!', 'success');
        }}
        title="Setup Authenticator App (2FA)"
        description="Scan the QR Code using Google Authenticator, Authy, or Microsoft Authenticator and enter the 6-digit passcode to verify."
      />
    </div>
  );
};

export const DashboardTab = React.memo(DashboardTabComponent);
