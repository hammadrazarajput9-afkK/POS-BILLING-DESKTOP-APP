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
    title: 'Tabs & Screen Access',
    subtitle: 'Control which main tabs and analytics screens salesman accounts can open',
    items: [
      {
        key: 'canViewDashboard',
        label: 'View Dashboard',
        description: 'Open the live Dashboard overview & cash flow screen',
      },
      {
        key: 'canViewReports',
        label: 'View Financial Reports',
        description: 'Open Reports tab (sales, expenses, stock & summary exports)',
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
    title: 'POS Billing & Sales',
    subtitle: 'Control selling, returns, and invoice void/delete permissions',
    items: [
      {
        key: 'canCreateSale',
        label: 'Create POS Sales & Bills',
        description: 'Use POS Cart terminal to complete retail/wholesale bills',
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
    title: 'Inventory & Cost Privacy',
    subtitle: 'Control stock changes and visibility of cost prices & profit margins',
    items: [
      {
        key: 'canViewInventory',
        label: 'View Inventory Master',
        description: 'Browse stock quantities, IMEIs, and product catalog',
      },
      {
        key: 'canViewUsedMobiles',
        label: 'View Used Android / Mobiles Tab',
        description: 'Access Used Mobiles stock, cost/sale price & seller purchase slips',
      },
      {
        key: 'canEditInventory',
        label: 'Add / Edit Stock & Used Mobiles',
        description: 'Add new products, used mobiles, or update item details',
      },
      {
        key: 'canDeleteInventory',
        label: 'Archive / Delete Products',
        description: 'Archive or permanently remove inventory items',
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
    subtitle: 'Control party bills, supplier balances, payments, and bill edits',
    items: [
      {
        key: 'canManagePurchases',
        label: 'Record Stock Inward Bills',
        description: 'Create inward stock bills and receive inventory from suppliers',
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
    ],
  },
  {
    id: 'khata',
    title: 'Customer Khata & Ledger',
    subtitle: 'Control customer accounts, credit entries, and ledger history edits',
    items: [
      {
        key: 'canManageKhata',
        label: 'Manage Khata & Record Entries',
        description: 'View customer ledgers, create accounts, add You Gave / You Got entries',
      },
      {
        key: 'canDeleteKhata',
        label: 'Edit / Delete Khata Accounts & Entries',
        description: 'Modify or delete existing historical ledger entries and customer accounts',
      },
    ],
  },
  {
    id: 'finance',
    title: 'Expenses, Daily Closing & Backups',
    subtitle: 'Control operational cash entries, closing tallies, and JSON backups',
    items: [
      {
        key: 'canManageExpenses',
        label: 'Add Daily Expenses',
        description: 'Record shop expenses and manage expense entries',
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
        key: 'canDeleteDailyClosing',
        label: 'Delete Daily Closing Records',
        description: 'Remove saved historical daily closing snapshots',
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
