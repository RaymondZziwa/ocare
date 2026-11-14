import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/**
 * The ONLY place PrismaService is provided. It's global, so every module gets this one
 * instance (one connection pool). Never add PrismaService to another module's `providers`
 * — each listing creates another client with its own pool of database connections.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
