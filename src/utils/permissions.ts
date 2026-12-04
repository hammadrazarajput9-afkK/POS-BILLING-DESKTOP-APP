import { RolePermissions, UserRole } from '../types';

export type { RolePermissions };

export const ROLE_PERMISSIONS: Record<UserRole, RolePermissions> = {
  admin: {
    canCreateSale: true,
    canProcessReturns: true,
    canDeleteSale: true,
    canViewInventory: true,
    canViewUsedMobiles: true,
    canEditInventory: true,
    canDeleteInventory: true,
    canManagePurchases: true,
    canViewSupplierFinancials: true,
    canSettleSupplierPayments: true,
    canEditPurchaseMultipleTimes: true,
    canReversePurchase: true,
    canDeletePurchase: true,
    canViewCostAndProfit: true,
    canManageKhata: true,
    canDeleteKhata: true,
    canManageExpenses: true,
    canDeleteExpenses: true,
    canManageDailyClosing: true,
    canDeleteDailyClosing: true,
    canViewDashboard: true,
    canViewReports: true,
    canChangeSettings: true,
    canRestoreBackup: true,
    canExportBackup: true,
    canViewAuditLogs: true,
    canApplyDiscount: true,
    canEditWholesaleRate: true,
    canCreateCreditSale: true,
    canUseWholesaleMode: true,
    canEditCompletedSale: true,
    canViewSaleHistory: true,
    canPrintOrShareInvoice: true,
    canExportSalesReport: true,
    canAddNewProduct: true,
    canAddUsedMobile: true,
    canViewUsedCustomers: true,
    canManageCategories: true,
    canUseBarcodeGenerator: true,
    canExportInventory: true,
    canEditPurchasePrices: true,
    canExportPurchases: true,
    canAddKhataCustomer: true,
    canAddKhataEntry: true,
    canEditCustomerProfile: true,
    canExportKhata: true,
    canManageExpenseCategories: true,
    canManageOnlineAccounts: true,
    canExportFinance: true,
    canExportReports: true,
  },
  salesman: {
    canCreateSale: true,
    canProcessReturns: false,
    canDeleteSale: false,
    canViewInventory: true,
    canViewUsedMobiles: true,
    canEditInventory: true,
    canDeleteInventory: false,
    canManagePurchases: true,
    canViewSupplierFinancials: false,
    canSettleSupplierPayments: false,
    canEditPurchaseMultipleTimes: false,
    canReversePurchase: false,
    canDeletePurchase: false,
    canViewCostAndProfit: false,
    canManageKhata: true,
    canDeleteKhata: false,
    canManageExpenses: false,
    canDeleteExpenses: false,
    canManageDailyClosing: false,
    canDeleteDailyClosing: false,
    canViewDashboard: false,
    canViewReports: false,
    canChangeSettings: false,
    canRestoreBackup: false,
    canExportBackup: true,
    canViewAuditLogs: false,
    canApplyDiscount: true,
    canEditWholesaleRate: true,
    canCreateCreditSale: true,
    canUseWholesaleMode: true,
    canEditCompletedSale: true,
    canViewSaleHistory: true,
    canPrintOrShareInvoice: true,
    canExportSalesReport: true,
    canAddNewProduct: true,
    canAddUsedMobile: true,
    canViewUsedCustomers: true,
    canManageCategories: false,
    canUseBarcodeGenerator: true,
    canExportInventory: true,
    canEditPurchasePrices: true,
    canExportPurchases: true,
    canAddKhataCustomer: true,
    canAddKhataEntry: true,
    canEditCustomerProfile: false,
    canExportKhata: true,
    canManageExpenseCategories: false,
    canManageOnlineAccounts: false,
    canExportFinance: true,
    canExportReports: true,
  },
};

export interface SalesmanPermissionItemMeta {
  key: keyof RolePermissions;
  label: string;
  description: string;
}

export interface SalesmanPermissionGroupMeta {
  id: string;
  title: string;
  subtitle: string;
  items: SalesmanPermissionItemMeta[];
}

export const SALESMAN_PERMISSION_GROUPS: SalesmanPermissionGroupMeta[] = [
  {
    id: 'screens',
    title: 'Tabs, Analytics & Reports Access',
    subtitle: 'Control which main tabs, analytics screens, and report exports salesman can access',
    items: [
      {
        key: 'canViewDashboard',
        label: 'View Dashboard',
        description: 'Open the live Dashboard overview & cash flow screen',
      },
      {
        key: 'canViewReports',
        label: 'View Financial Reports',
        description: 'Open Reports tab (sales, expenses, stock & summary screens)',
      },
      {
        key: 'canExportReports',
        label: 'Export / Print Financial Reports',
        description: 'Download PDF/CSV/printouts from the Financial Reports screen',
      },
      {
        key: 'canViewAuditLogs',
        label: 'View Activity Center',
        description: 'Inspect shop-wide audit trail & action history logs',
      },
      {
        key: 'canChangeSettings',
        label: 'Access Shop Profile & Backup Settings',
        description: 'Allow opening Store Profile, Themes & Backups (Users & Restrictions remain Admin-only)',
      },
    ],
  },
  {
    id: 'pos',
    title: 'POS Billing, Discounts & Invoices',
    subtitle: 'Fine-grain controls from small cart discounts & printouts to wholesale billing & invoice editing',
    items: [
      {
        key: 'canCreateSale',
        label: 'Create POS Sales & Bills',
        description: 'Use POS Cart terminal to complete retail/wholesale bills',
      },
      {
        key: 'canUseWholesaleMode',
        label: 'Use Wholesale Billing Mode',
        description: 'Switch POS terminal into Wholesale B2B billing mode',
      },
      {
        key: 'canEditWholesaleRate',
        label: 'Edit Cart Unit Rate / Wholesale Rate',
        description: 'Override custom per-unit wholesale selling rates directly inside cart',
      },
      {
        key: 'canApplyDiscount',
        label: 'Apply Bill Discount',
        description: 'Enter or modify flat discount amounts on POS checkout bills',
      },
      {
        key: 'canCreateCreditSale',
        label: 'Create Credit / Udhar Bills',
        description: 'Issue unpaid/partial credit bills linked to customer Khata accounts',
      },
      {
        key: 'canViewSaleHistory',
        label: 'View Completed Sales History',
        description: 'Browse past completed/cancelled invoices & bill history',
      },
      {
        key: 'canPrintOrShareInvoice',
        label: 'Print & WhatsApp Share Invoices',
        description: 'Print thermal/A4 receipts, generate invoice photos & share on WhatsApp',
      },
      {
        key: 'canEditCompletedSale',
        label: 'Edit / Load Completed Invoices into Cart',
        description: 'Re-open completed bills back into POS cart for modifications',
      },
      {
        key: 'canExportSalesReport',
        label: 'Export Sales History CSV / PDF',
        description: 'Export completed sales tables and billing logs from POS history',
      },
      {
        key: 'canProcessReturns',
        label: 'Process Sales Returns & Refunds',
        description: 'Open Sales Return flow and refund items back to stock',
      },
      {
        key: 'canDeleteSale',
        label: 'Cancel / Delete Invoices',
        description: 'Void or permanently delete completed sales invoices',
      },
    ],
  },
  {
    id: 'inventory',
    title: 'Inventory, Used Android & Barcodes',
    subtitle: 'Control stock creation, used mobile receipts, category tools, barcodes & cost privacy',
    items: [
      {
        key: 'canViewInventory',
        label: 'View Inventory Master',
        description: 'Browse stock quantities, IMEIs, and product catalog',
      },
      {
        key: 'canAddNewProduct',
        label: 'Add Brand-New Products',
        description: 'Open Add Product modal and create new non-used inventory items',
      },
      {
        key: 'canEditInventory',
        label: 'Edit Existing Stock Details & Adjust Qty',
        description: 'Update existing product details, variants, IMEIs & stock adjustments',
      },
      {
        key: 'canDeleteInventory',
        label: 'Archive / Delete Products',
        description: 'Archive or permanently remove inventory items',
      },
      {
        key: 'canViewUsedMobiles',
        label: 'View Used Android / Mobiles Tab',
        description: 'Access Used Mobiles stock list and device status',
      },
      {
        key: 'canAddUsedMobile',
        label: 'Add Used Mobile Purchases',
        description: 'Record used mobile buybacks with customer photo, CNIC & specs',
      },
      {
        key: 'canViewUsedCustomers',
        label: 'View Used Seller CNIC, Photo & Receipts',
        description: 'Open Used Mobile purchase slips, seller photos & CNIC records',
      },
      {
        key: 'canManageCategories',
        label: 'Add / Edit / Delete Categories',
        description: 'Create, rename or delete product categories',
      },
      {
        key: 'canUseBarcodeGenerator',
        label: 'Generate & Print Barcode Labels',
        description: 'Open barcode sticker generator & print labels',
      },
      {
        key: 'canExportInventory',
        label: 'Export Inventory CSV / PDF',
        description: 'Download stock sheets and IMEI inventory lists',
      },
      {
        key: 'canViewCostAndProfit',
        label: 'View Cost Prices & Profit Margins',
        description: 'Show purchase cost, wholesale cost, stock asset value & net profit',
      },
    ],
  },
  {
    id: 'purchases',
    title: 'Stock Inward & Suppliers',
    subtitle: 'Control party bills, supplier balances, inward prices, payments, and bill edits',
    items: [
      {
        key: 'canManagePurchases',
        label: 'Record Stock Inward Bills',
        description: 'Create inward stock bills and receive inventory from suppliers',
      },
      {
        key: 'canEditPurchasePrices',
        label: 'Enter / Edit Prices Inside Stock Inward',
        description: 'Modify cost, wholesale & sale price fields inside Stock Inward rows',
      },
      {
        key: 'canViewSupplierFinancials',
        label: 'View Supplier Balances, Paid & Phone',
        description: 'See supplier due amounts, paid amounts, bill totals & party numbers',
      },
      {
        key: 'canSettleSupplierPayments',
        label: 'Pay / Settle Supplier Dues',
        description: 'Record payments against unpaid supplier inward bills',
      },
      {
        key: 'canEditPurchaseMultipleTimes',
        label: 'Edit Any Inward Bill Freely',
        description: 'Bypass the 1-time edit limit and edit any supplier inward bill',
      },
      {
        key: 'canReversePurchase',
        label: 'Reverse Inward Bills',
        description: 'Reverse a completed stock inward bill and restore stock',
      },
      {
        key: 'canDeletePurchase',
        label: 'Delete Inward Bills',
        description: 'Permanently delete supplier stock inward bills',
      },
      {
        key: 'canExportPurchases',
        label: 'Export / Print Supplier Purchase Bills',
        description: 'Download PDFs, CSVs & WhatsApp bills from Stock Inward tab',
      },
    ],
  },
  {
    id: 'khata',
    title: 'Customer Khata & Ledger',
    subtitle: 'Control customer creation, ledger entries, profile edits & exports',
    items: [
      {
        key: 'canManageKhata',
        label: 'View Customer Khata Directory',
        description: 'Open Customer Khata tab and view customer account ledgers',
      },
      {
        key: 'canAddKhataCustomer',
        label: 'Create New Khata Accounts',
        description: 'Add new retail/wholesale customer accounts to Khata',
      },
      {
        key: 'canAddKhataEntry',
        label: 'Record You Gave / You Got Entries',
        description: 'Add credit/debit/payment transactions inside customer accounts',
      },
      {
        key: 'canEditCustomerProfile',
        label: 'Edit Customer Profile, Credit Limit & Photo',
        description: 'Update customer phone, shop name, CNIC, photo & credit limit',
      },
      {
        key: 'canDeleteKhata',
        label: 'Edit / Delete Khata Accounts & Entries',
        description: 'Modify or delete existing historical ledger entries and customer accounts',
      },
      {
        key: 'canExportKhata',
        label: 'Export / Share Ledger PDF & WhatsApp Reminders',
        description: 'Generate Khata statements and send balance reminders',
      },
    ],
  },
  {
    id: 'finance',
    title: 'Expenses, Daily Closing & Backups',
    subtitle: 'Control operational cash entries, payment accounts, closing tallies & backups',
    items: [
      {
        key: 'canManageExpenses',
        label: 'Add Daily Expenses',
        description: 'Record shop expenses and manage expense entries',
      },
      {
        key: 'canManageExpenseCategories',
        label: 'Manage Expense Categories',
        description: 'Add, rename or remove expense category groups',
      },
      {
        key: 'canDeleteExpenses',
        label: 'Delete Daily Expenses',
        description: 'Remove previously recorded expense entries',
      },
      {
        key: 'canManageDailyClosing',
        label: 'Save Daily Closing Tally',
        description: 'Submit daily cash drawer & digital wallet closing records',
      },
      {
        key: 'canManageOnlineAccounts',
        label: 'Add / Edit / Delete Bank & Wallet Accounts',
        description: 'Modify online payment accounts inside Daily Closing & POS',
      },
      {
        key: 'canDeleteDailyClosing',
        label: 'Delete Daily Closing Records',
        description: 'Remove saved historical daily closing snapshots',
      },
      {
        key: 'canExportFinance',
        label: 'Export Expenses & Daily Closing CSV / PDF',
        description: 'Print or download Expense sheets and Daily Closing tally PDFs',
      },
      {
        key: 'canExportBackup',
        label: 'Export JSON Backups',
        description: 'Download database backup JSON files for safety',
      },
      {
        key: 'canRestoreBackup',
        label: 'Restore JSON Backups',
        description: 'Overwrite shop database from a backup file',
      },
    ],
  },
];

export function getEffectiveRolePermissions(
  role: UserRole = 'admin',
  customSalesmanPermissions?: Partial<RolePermissions>
): RolePermissions {
  if (role === 'admin') {
    return ROLE_PERMISSIONS.admin;
  }
  const base = ROLE_PERMISSIONS.salesman;
  if (!customSalesmanPermissions) {
    return base;
  }
  const merged: RolePermissions = { ...base };
  (Object.keys(base) as Array<keyof RolePermissions>).forEach(key => {
    const override = customSalesmanPermissions[key];
    if (typeof override === 'boolean') {
      merged[key] = override;
    }
  });
  return merged;
}

export function hasPermission(
  role: UserRole = 'admin',
  permission: keyof RolePermissions,
  customSalesmanPermissions?: Partial<RolePermissions>
): boolean {
  if (role === 'admin') return true;
  if (customSalesmanPermissions && typeof customSalesmanPermissions[permission] === 'boolean') {
    return Boolean(customSalesmanPermissions[permission]);
  }
  const permSet = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.admin;
  return !!permSet[permission];
}

export function enforcePermission(
  role: UserRole = 'admin',
  permission: keyof RolePermissions,
  actionName: string,
  customSalesmanPermissions?: Partial<RolePermissions>
): boolean {
  if (!hasPermission(role, permission, customSalesmanPermissions)) {
    console.warn(`[Permission Denied] Role "${role}" attempted unauthorized action: ${actionName}`);
    return false;
  }
  return true;
}
