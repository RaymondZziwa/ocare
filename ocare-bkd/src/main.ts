// Every "today", "this week" and "this month" in the API is a Kampala day, whatever clock the
// server runs on (servers are usually UTC, which made the dashboard and reports start the day at
// 3am while the daily close-out started at midnight). Override with APP_TIMEZONE if needed.
process.env.TZ = process.env.APP_TIMEZONE || 'Africa/Kampala';

import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import compression from 'compression';

import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: needed to verify signed Marz callbacks (HMAC over the exact bytes received)
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // Close the database pool cleanly when the process is restarted/stopped (pm2, deploys)
  app.enableShutdownHooks();

  // gzip API responses (stock lists, reports) — much faster on slow connections
  app.use(compression({ threshold: 1024 }));
  app.use(cookieParser());

  app.enableCors({
    origin: [
      'http://localhost:5173',
      'http://localhost:5170',
      'https://ocare-web.netlify.app',
      'https://ocareportal.netlify.app',
      'https://www.ocareug.com',
      'http://localhost',
      'https://localhost',
      'capacitor://localhost',
      // Ocare Portal Windows app
      'app://portal',
    ],
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: 'Content-Type, Authorization, X-Requested-With',
  });

  await app.listen(process.env.PORT ?? 3800);
}
bootstrap();
