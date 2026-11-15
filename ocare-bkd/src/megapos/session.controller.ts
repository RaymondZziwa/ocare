import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Unlocking the till after 30 minutes without activity: the signed-in staff member
 * re-enters their password. Five wrong tries in 10 minutes signs them out.
 */
const attempts = new Map<string, { count: number; first: number }>();

@Controller('api/session')
@UseGuards(JwtAuthGuard)
export class SessionController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('verify-password')
  @HttpCode(HttpStatus.OK)
  async verify(@Req() req: any, @Body() dto: { password: string }) {
    const id = req.user?.id;
    const now = Date.now();
    const a = attempts.get(id) || { count: 0, first: now };
    if (now - a.first > 10 * 60_000) { a.count = 0; a.first = now; }
    if (a.count >= 5) throw new BadRequestException({ message: 'Too many wrong tries. Please sign in again.', signOut: true });

    const emp = await this.prisma.employee.findUnique({ where: { id }, select: { password: true, isActive: true } });
    if (!emp || !emp.isActive) throw new UnauthorizedException({ message: 'Please sign in again.', signOut: true });
    const ok = !!dto?.password && (await bcrypt.compare(String(dto.password), emp.password));
    if (!ok) {
      a.count += 1;
      attempts.set(id, a);
      throw new BadRequestException({ message: a.count >= 5 ? 'Too many wrong tries. Please sign in again.' : `Wrong password (${5 - a.count} tries left).`, signOut: a.count >= 5 });
    }
    attempts.delete(id);
    return { status: 200, message: 'Unlocked' };
  }
}
