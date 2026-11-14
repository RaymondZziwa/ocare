import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'src/prisma/prisma.service';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';
import { SENSITIVE_PERMISSIONS, isSuperRole } from './permissions';

export interface StaffContext {
  id: string;
  name: string;
  roleName: string;
  permissions: string[];
  isSuper: boolean;
}

/** Loads the employee's role permissions fresh from the database (role changes apply immediately). */
export async function loadStaffContext(prisma: PrismaService, req: any): Promise<StaffContext | null> {
  if (req.staff) return req.staff as StaffContext;
  const id = req.user?.id;
  if (!id) return null;
  const emp = await prisma.employee.findUnique({
    where: { id },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      isActive: true,
      role: { select: { name: true, permissions: { select: { value: true } } } },
    },
  });
  if (!emp || !emp.isActive) return null;
  const ctx: StaffContext = {
    id: emp.id,
    name: `${emp.firstName} ${emp.lastName}`.trim(),
    roleName: emp.role?.name || '',
    permissions: (emp.role?.permissions || []).map((p: { value: string }) => p.value),
    isSuper: isSuperRole(emp.role?.name),
  };
  req.staff = ctx;
  return ctx;
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length) return true;

    const req = context.switchToHttp().getRequest();
    const staff = await loadStaffContext(this.prisma, req);
    if (!staff) throw new UnauthorizedException('Please sign in again.');
    if (staff.isSuper || required.some((p) => staff.permissions.includes(p))) return true;

    const label = SENSITIVE_PERMISSIONS.find((p) => p.value === required[0])?.name || required[0];
    throw new ForbiddenException(`Your role (${staff.roleName || 'none'}) can't do this. Ask an administrator for the "${label}" permission.`);
  }
}
