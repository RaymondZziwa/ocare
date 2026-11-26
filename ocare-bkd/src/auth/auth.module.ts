// src/auth/auth.module.ts
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PrismaModule } from '../prisma/prisma.module';
import { HttpModule } from '@nestjs/axios';
import { JwtRefreshStrategy } from 'src/guards/jwt-refresh.strategy';
import { JwtStrategy } from 'src/guards/jwt.strategy';
import { PasswordResetService } from './password-reset.service';
import { PasswordResetController } from './password-reset.controller';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') || 'fallback-secret',
        signOptions: { expiresIn: '1d' },
      }),
      inject: [ConfigService],
    }),
    PrismaModule,
    HttpModule,
    ConfigModule, // Make sure ConfigModule is imported
  ],
  controllers: [AuthController, PasswordResetController],
  providers: [AuthService, JwtStrategy, JwtRefreshStrategy, PasswordResetService],
  exports: [AuthService],
})
export class AuthModule {}
