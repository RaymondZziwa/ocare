import { Module } from '@nestjs/common';
import { AuthController } from './auth/webAuth.controller';
import { AuthService } from './auth/webAuthService.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { ResendMailService } from 'src/utils/mailing/mailing.service';
import { VerificationService } from './auth/verification.service';
import { WebProfileService } from './profile/webProfile.service';
import { GoogleStrategy } from 'src/guards/google.strategy';
import { AddressController } from './auth/address.controller';

@Module({
  controllers: [AuthController, AddressController],
  providers: [
    AuthService,
    JwtService,
    ResendMailService,
    ConfigService,
    VerificationService,
    WebProfileService,
    GoogleStrategy,
  ],
})
export class WebAppModule {}
