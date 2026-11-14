import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuditService } from './audit.service';
import { PermissionsGuard, loadStaffContext } from './permissions.guard';
import { RequirePermission } from './require-permission.decorator';
import { SENSITIVE_PERMISSIONS } from './permissions';

@Controller('api/access')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AccessController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The signed-in employee's current permissions (the Portal refreshes its menu/buttons from this). */
  @Get('me')
  async me(@Req() req: any) {
    const staff = await loadStaffContext(this.prisma, req);
    const all = staff?.isSuper
      ? [...new Set([...(staff?.permissions || []), ...SENSITIVE_PERMISSIONS.map((p) => p.value)])]
      : staff?.permissions || [];
    return {
      status: 200,
      message: 'ok',
      data: { id: staff?.id, name: staff?.name, roleName: staff?.roleName, isSuper: !!staff?.isSuper, permissions: all },
    };
  }

  @Get('audit-log')
  @RequirePermission('view_audit_log')
  auditLog(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('action') action?: string,
    @Query('employeeId') employeeId?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.audit.list({ from, to, action, employeeId, search, page: Number(page), pageSize: Number(pageSize) });
  }
}
