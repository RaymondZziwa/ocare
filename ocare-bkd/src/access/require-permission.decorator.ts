import { SetMetadata } from '@nestjs/common';
import type { SensitivePermission } from './permissions';

export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';

/** Staff must have (any one of) these permissions. Use with @UseGuards(JwtAuthGuard, PermissionsGuard). */
export const RequirePermission = (...permissions: SensitivePermission[]) => SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
