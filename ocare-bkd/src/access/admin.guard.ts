import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { loadStaffContext } from './permissions.guard';

/** System Configuration: only the Administrator role. Use after JwtAuthGuard. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const staff = await loadStaffContext(this.prisma, req);
    if (!staff) throw new UnauthorizedException('Please sign in again.');
    if (staff.isSuper) return true;
    throw new ForbiddenException('Only the Administrator can change system settings.');
  }
}
