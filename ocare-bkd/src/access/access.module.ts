import { Global, Module } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuditService } from './audit.service';
import { PermissionsGuard } from './permissions.guard';
import { AccessBootstrap } from './access.bootstrap';
import { AccessController } from './access.controller';

/** Staff permissions on sensitive actions + audit log. Global so any module can use the guard and AuditService. */
@Global()
@Module({
  controllers: [AccessController],
  providers: [PrismaService, AuditService, PermissionsGuard, AccessBootstrap],
  exports: [AuditService, PermissionsGuard],
})
export class AccessModule {}
