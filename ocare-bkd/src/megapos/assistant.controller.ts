import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { loadStaffContext } from 'src/access/permissions.guard';
import { AssistantService } from './assistant.service';

/** The in-app assistant (any signed-in staff; answers are limited to what their role can see). */
@Controller('api/assistant')
@UseGuards(JwtAuthGuard)
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly prisma: PrismaService,
  ) {}

  private async staff(req: any) {
    const s = await loadStaffContext(this.prisma, req);
    if (!s) throw new UnauthorizedException('Please sign in again.');
    return s;
  }

  @Get('status')
  async status(@Req() req: any) {
    return this.assistant.status(await this.staff(req));
  }

  /** { messages: [{ role: 'user' | 'assistant', content: string }] } — the conversation so far */
  @Post('chat')
  @HttpCode(HttpStatus.OK)
  async chat(@Req() req: any, @Body('messages') messages: any) {
    return this.assistant.chat(await this.staff(req), messages);
  }
}
