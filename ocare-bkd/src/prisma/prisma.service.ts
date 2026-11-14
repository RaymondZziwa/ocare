import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';

let instances = 0;

/**
 * Builds the MariaDB pool settings from DATABASE_URL plus limits:
 *   DB_POOL_SIZE         max connections this API may open      (default 10)
 *   DB_POOL_MIN_IDLE     connections kept open when quiet         (default 1)
 *   DB_POOL_IDLE_TIMEOUT seconds before an unused one is closed   (default 60)
 * The MariaDB driver's own defaults keep every connection open for good (minimumIdle =
 * connectionLimit), which is why sleeping connections piled up on the server.
 */
function poolConfig(databaseUrl: string, config: ConfigService) {
  const url = new URL(databaseUrl);
  const num = (key: string, fallback: number) => {
    const n = Number(config.get<string>(key));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const connectionLimit = Math.max(1, num('DB_POOL_SIZE', 10));
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    connectionLimit,
    minimumIdle: Math.min(num('DB_POOL_MIN_IDLE', 1), connectionLimit),
    idleTimeout: num('DB_POOL_IDLE_TIMEOUT', 60),
    acquireTimeout: num('DB_POOL_ACQUIRE_TIMEOUT_MS', 15000),
    connectTimeout: 10000,
    // Keep SSL etc. if they were set as ?ssl=true on DATABASE_URL
    ...(url.searchParams.get('ssl') === 'true' ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService) {
    const databaseUrl = configService.getOrThrow<string>('DATABASE_URL');
    const pool = poolConfig(databaseUrl, configService);
    super({ adapter: new PrismaMariaDb(pool) });

    instances += 1;
    if (instances > 1) {
      // Should never happen; means PrismaService was added to a module's providers again
      this.logger.error(`More than one PrismaService created (${instances}). Each one opens its own pool — provide it only in PrismaModule.`);
    } else {
      this.logger.log(`Database pool: up to ${pool.connectionLimit} connections, idle ones closed after ${pool.idleTimeout}s`);
    }
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
