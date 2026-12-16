import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@sidomni/shared';

export const IS_PUBLIC_KEY = 'sidomni:isPublic';
export const REQUIRED_PERMISSIONS_KEY = 'sidomni:requiredPermissions';
export const REQUIRE_RECENT_AUTH_KEY = 'sidomni:requireRecentAuth';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const RequirePermissions = (...permissions: PermissionCode[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
export const RequireRecentAuth = () => SetMetadata(REQUIRE_RECENT_AUTH_KEY, true);
