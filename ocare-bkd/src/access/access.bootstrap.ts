import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { INITIAL_GRANTS, SENSITIVE_PERMISSIONS, isSuperRole } from './permissions';

/** Makes sure the sensitive-action permissions exist and the Administrator role has them. */
@Injectable()
export class AccessBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(AccessBootstrap.name);

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap() {
    try {
      const existing = new Set(
        (
          await this.prisma.permission.findMany({
            where: { value: { in: SENSITIVE_PERMISSIONS.map((p) => p.value) } },
            select: { value: true },
          })
        ).map((p: { value: string }) => p.value),
      );

      for (const p of SENSITIVE_PERMISSIONS) {
        await this.prisma.permission.upsert({
          where: { value: p.value },
          update: { name: p.name, module: p.module },
          create: { value: p.value, name: p.name, module: p.module },
        });
      }

      const roles = await this.prisma.role.findMany({ select: { id: true, name: true, permissions: { select: { value: true } } } });
      for (const role of roles) {
        const have = new Set(role.permissions.map((p: { value: string }) => p.value));
        const add = SENSITIVE_PERMISSIONS.filter((p) => {
          if (have.has(p.value)) return false;
          if (isSuperRole(role.name)) return true;
          const via = INITIAL_GRANTS[p.value];
          return !existing.has(p.value) && !!via && have.has(via);
        }).map((p) => ({ value: p.value }));
        if (add.length) {
          await this.prisma.role.update({ where: { id: role.id }, data: { permissions: { connect: add } } });
          this.logger.log(`Granted ${add.map((a) => a.value).join(', ')} to role "${role.name}"`);
        }
      }
    } catch (err) {
      this.logger.error(`Could not set up sensitive-action permissions: ${(err as Error).message}`);
    }
  }
}
