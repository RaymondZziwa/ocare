/**
 * Permissions for sensitive actions. They are created on startup (AccessBootstrap)
 * and given to the Administrator role; give them to other roles from
 * System Configuration → Roles in the Portal.
 */
export const SENSITIVE_PERMISSIONS = [
  { value: 'issue_refunds', name: 'Issue Refunds', module: 'Sensitive Actions' },
  { value: 'adjust_stock', name: 'Adjust Stock Quantities', module: 'Sensitive Actions' },
  { value: 'edit_sales', name: 'Edit Recorded Sales', module: 'Sensitive Actions' },
  { value: 'delete_sales', name: 'Delete Sales', module: 'Sensitive Actions' },
  { value: 'review_prescriptions', name: 'Approve/Reject Prescriptions', module: 'Sensitive Actions' },
  { value: 'close_out_day', name: 'Daily Close-out', module: 'Sensitive Actions' },
  { value: 'view_audit_log', name: 'View Audit Log', module: 'Sensitive Actions' },
  { value: 'manage_settings', name: 'Branding, Settings & Owner Report', module: 'Sensitive Actions' },
  { value: 'import_data', name: 'Import Stock/Customers from Excel', module: 'Sensitive Actions' },
  { value: 'view_rx_register', name: 'View Prescription & Controlled Register', module: 'Sensitive Actions' },
  { value: 'manage_purchase_orders', name: 'Purchase Orders & Goods Received', module: 'Sensitive Actions' },
  { value: 'withdraw_funds', name: 'Withdraw Funds & Pay Bills', module: 'Sensitive Actions' },
] as const;

export type SensitivePermission = (typeof SENSITIVE_PERMISSIONS)[number]['value'];

/**
 * When one of these permissions is created for the first time, roles that already
 * have the listed module permission get it too, so day-to-day work isn't blocked
 * the moment this ships (pharmacists keep reviewing prescriptions).
 */
export const INITIAL_GRANTS: Partial<Record<SensitivePermission, string>> = {
  review_prescriptions: 'access_sales_module',
  manage_settings: 'create_and_modify_company_profile',
  view_rx_register: 'access_sales_module',
  manage_purchase_orders: 'access_inventory_module',
  withdraw_funds: 'access_finance_module',
};

/** Role names that always pass permission checks. */
export const isSuperRole = (name?: string | null) => !!name && /^(administrator|admin|super ?admin|super ?user)$/i.test(name.trim());
