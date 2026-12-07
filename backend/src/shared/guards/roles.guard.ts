import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTHENTICATED_KEY, ENFORCE_LISTED_ROLES_KEY, ROLES_KEY } from '../decorators/roles.decorator';
import { PERMISSIONS_KEY, PermissionRequirement } from '../decorators/permissions.decorator';
import { UserRole } from '@prisma/client';

const MANAGER_RANK = new Map<string, number>([['OWNER', 3], ['ADMIN', 2], ['DOCTOR', 1]]);

const roleRank = (role: string | undefined): number => MANAGER_RANK.get(role ?? '') ?? 0;

export const canManageRole = (actor: string | undefined, target: string | undefined): boolean =>
  actor === 'OWNER' || roleRank(actor) > roleRank(target);

/**
 * @cc [owner:nareshshah139,label:security] manager-roles-pass-role-gate
 * Roles rank OWNER > ADMIN > DOCTOR > every other role. A role MUST pass a Roles() list when it is
 * listed, or when it is OWNER, ADMIN or DOCTOR and ranks at or above the lowest-ranked role in the
 * list: OWNER passes every list, Roles(OWNER) admits only OWNER, Roles(ADMIN) and
 * Roles(OWNER, ADMIN) deny DOCTOR, and a list with any role below DOCTOR still admits OWNER,
 * ADMIN and DOCTOR. With EnforceListedRoles(), every role MUST be listed, so rank never widens
 * the list. Other roles MUST be listed, and a request without a user role MUST be denied on a
 * role-listed route.
 */
export function roleMeetsRoles(role: string | undefined, required: readonly UserRole[]): boolean {
  if (!role) return false;
  return required.includes(role as UserRole) || (roleRank(role) > 0 && roleRank(role) >= Math.min(...required.map(roleRank)));
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  /**
   * @cc [owner:nareshshah139,label:security] route-access-declarations
   * Routes without a public, authenticated, role or permission declaration MUST be denied.
   * Permission-only routes defer to the permissions guard; public routes remain accessible.
   */
  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('isPublic', targets)) return true;
    const request = context.switchToHttp().getRequest();
    const user = request.user as { role?: UserRole } | undefined;
    const methodRoles = this.reflector.get<UserRole[]>(ROLES_KEY, context.getHandler());
    const methodPermissions = this.reflector.get<PermissionRequirement[]>(PERMISSIONS_KEY, context.getHandler());
    const authenticated = this.reflector.get<boolean>(AUTHENTICATED_KEY, context.getHandler()) ??
      ((!methodRoles?.length && !methodPermissions?.length) ? this.reflector.get<boolean>(AUTHENTICATED_KEY, context.getClass()) : false);
    if (authenticated) return !!user?.role;
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      const permissions = this.reflector.getAllAndOverride<PermissionRequirement[]>(PERMISSIONS_KEY, targets);
      return !!user?.role && !!permissions?.length;
    }

    if (this.reflector.getAllAndOverride<boolean>(ENFORCE_LISTED_ROLES_KEY, targets)) {
      return !!user?.role && requiredRoles.includes(user.role);
    }

    return roleMeetsRoles(user?.role, requiredRoles);
  }
} 