import {
  Body,
  Controller,
  Headers,
  HttpCode,
  InternalServerErrorException,
  HttpStatus,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { AppPaymentsService } from './payments.service';

/** Callbacks older or newer than this are rejected (replay protection). */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * Public endpoint Marz calls when a collection or transfer finishes.
 * Point MARZ_CALLBACK_URL (or MARZ_APP_CALLBACK_URL) at:
 *   https://<api-domain>/api/payments/marz/callback
 *
 * Signing: turn on callback signing in the Marz dashboard and put the signing
 * secret in MARZ_WEBHOOK_SECRET. Every callback must then carry
 *   X-MarzPay-Timestamp: <unix seconds>
 *   X-MarzPay-Signature: t=<timestamp>,v1=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
 * Unsigned, stale or tampered callbacks get 401 and change nothing.
 * Without the secret, callbacks are still accepted (with a warning) so payments keep working.
 */
@Controller()
export class PaymentsCallbackController {
  private readonly logger = new Logger(PaymentsCallbackController.name);
  private warnedUnsigned = false;

  constructor(
    private readonly payments: AppPaymentsService,
    private readonly config: ConfigService,
  ) {}

  // The second path is where older Marz dashboard settings send callbacks
  @Post(['api/payments/marz/callback', 'api/transactions/marz-callback'])
  @HttpCode(HttpStatus.OK)
  async marzCallback(
    @Req() req: RawBodyRequest<Request>,
    @Body() body: any,
    @Headers('x-marzpay-timestamp') timestampHeader?: string,
    @Headers('x-marzpay-signature') signatureHeader?: string,
  ) {
    this.verifySignature(req.rawBody, timestampHeader, signatureHeader);
    try {
      return await this.payments.handleCallback(body);
    } catch (err) {
      // Answer 500 so Marz sends the callback again instead of the payment being lost
      this.logger.error(`Marz callback failed: ${(err as Error).message}`);
      throw new InternalServerErrorException('Callback could not be processed, please retry.');
    }
  }

  private verifySignature(raw: Buffer | undefined, timestampHeader?: string, signatureHeader?: string) {
    const secret = (this.config.get<string>('MARZ_WEBHOOK_SECRET') || '').trim();
    if (!secret) {
      if (!this.warnedUnsigned) {
        this.logger.warn('MARZ_WEBHOOK_SECRET is not set — Marz callbacks are accepted without signature checks.');
        this.warnedUnsigned = true;
      }
      return;
    }

    const reject = (why: string) => {
      this.logger.warn(`Rejected Marz callback: ${why}`);
      throw new UnauthorizedException('Invalid signature');
    };

    if (!raw || !raw.length) return reject('raw body unavailable');
    if (!signatureHeader) return reject('missing X-MarzPay-Signature');

    // Header format: t=<ts>,v1=<hex>[,v1=<hex>...] (more than one v1 during secret rotation)
    const parts = signatureHeader.split(',').map((p) => p.trim());
    const t = parts.find((p) => p.startsWith('t='))?.slice(2) || timestampHeader || '';
    const candidates = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
    if (!candidates.length && /^[a-f0-9]{64}$/i.test(signatureHeader)) candidates.push(signatureHeader);

    const ts = Number(t);
    if (!Number.isFinite(ts) || ts <= 0) return reject('missing timestamp');
    if (Math.abs(Math.floor(Date.now() / 1000) - ts) > SIGNATURE_TOLERANCE_SECONDS) return reject('timestamp outside tolerance');
    if (!candidates.length) return reject('no v1 signature');

    const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
    const ok = candidates.some((hex) => {
      if (!/^[a-f0-9]+$/i.test(hex) || hex.length !== expected.length * 2) return false;
      return timingSafeEqual(Buffer.from(hex, 'hex'), expected);
    });
    if (!ok) return reject('signature mismatch');
  }
}

