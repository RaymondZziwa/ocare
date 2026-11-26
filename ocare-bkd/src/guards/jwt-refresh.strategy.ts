// src/auth/strategies/jwt-refresh.strategy.ts
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService } from 'src/auth/auth.service';
import type { Request } from 'express';

type JwtRefreshPayload = {
  sub: string;
  email?: string;
  lastName?: string;
  iat?: number;
};

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (request: Request) => {
          // "Refresh <token>" header first (Portal), cookie as fallback
          const authHeader = request.headers.authorization;
          if (authHeader?.startsWith('Refresh ')) return authHeader.slice(8);
          return (request.cookies?.refreshToken as string | undefined) ?? null;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('JWT_REFRESH_SECRET') ||
        'fallback-refresh-secret',
    });
  }

  async validate(payload: JwtRefreshPayload) {
    const userId = payload?.sub;

    if (!userId) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.authService.validateUser(userId);

    if (!user) {
      throw new UnauthorizedException('User not found or inactive');
    }
    // Password was changed after this token was issued → sign in again
    if (!this.authService.tokenStillValid(user, payload?.iat)) {
      throw new UnauthorizedException('Your password was changed. Please sign in again.');
    }

    return user;
  }
}
