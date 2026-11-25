import { SetMetadata } from '@nestjs/common';
import type { SensitivePermission } from './permissions';

/** Menu/module permissions (from System Configuration → Permissions) that endpoints can also require. */
export type ModulePermission =
  | 'access_finance_module'
  | 'access_sales_module'
  | 'access_inventory_module'
  | 'view_sales_reports'
  | 'view_inventory_reports';

export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';

/** Staff must have (any one of) these permissions. Use with @UseGuards(JwtAuthGuard, PermissionsGuard). */
/** Module permissions such as access_finance_module are accepted too. */
export const RequirePermission = (...permissions: (SensitivePermission | ModulePermission)[]) => SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
