import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PasswordResetService } from './password-reset.service';

/** Staff "forgot password" (no sign-in needed). */
@Controller('api/auth')
export class PasswordResetController {
  constructor(private readonly resets: PasswordResetService) {}

  private ip(req: Request) {
    const fwd = req.headers['x-forwarded-for'];
    return (typeof fwd === 'string' ? fwd.split(',')[0] : '') || req.ip || 'unknown';
  }

  /** { email } — always answers the same, whether or not the email has an account */
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  forgot(@Req() req: Request, @Body('email') email: string) {
    return this.resets.request(email, this.ip(req));
  }

  /** ?token= — is the link still valid? */
  @Get('reset-password/check')
  check(@Query('token') token: string) {
    return this.resets.check(token);
  }

  /** { token, password } */
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  reset(@Req() req: Request, @Body('token') token: string, @Body('password') password: string) {
    return this.resets.reset(token, password, this.ip(req));
  }
}
