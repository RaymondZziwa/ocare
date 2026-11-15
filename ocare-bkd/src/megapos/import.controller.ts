import { BadRequestException, Body, Controller, Get, Param, Post, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { ImportService, type ImportKind } from './import.service';

const KINDS: ImportKind[] = ['stock', 'customers', 'suppliers'];
const upload = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

@Controller('api/import')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ImportController {
  constructor(
    private readonly imports: ImportService,
    private readonly audit: AuditService,
  ) {}

  /** The Excel template (Read me + Stock + Customers + Suppliers sheets). */
  @Get('template')
  async template(@Res() res: Response) {
    const buf = await this.imports.template();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="MegaPOS-import-template.xlsx"');
    res.send(buf);
  }

  private kind(k: string): ImportKind {
    if (!KINDS.includes(k as ImportKind)) throw new BadRequestException('Unknown import type.');
    return k as ImportKind;
  }

  /** Reads the file and lists problems — nothing is saved. */
  @Post(':kind/preview')
  @RequirePermission('import_data')
  @UseInterceptors(upload)
  preview(@Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Body() body: { storeId?: string }) {
    if (!file?.buffer) throw new BadRequestException('Choose an Excel file.');
    return this.imports.preview(this.kind(kind), file.buffer, { storeId: body?.storeId || undefined });
  }

  /** Saves every valid row (rows with problems are skipped and listed). */
  @Post(':kind/commit')
  @RequirePermission('import_data')
  @UseInterceptors(upload)
  async commit(@Req() req: any, @Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Body() body: { storeId?: string; mode?: 'set' | 'add' }) {
    if (!file?.buffer) throw new BadRequestException('Choose an Excel file.');
    const k = this.kind(kind);
    const result = await this.imports.commit(k, file.buffer, { storeId: body?.storeId || undefined, mode: body?.mode, employeeId: req.user.id });
    await this.audit.log(req, {
      action: 'DATA_IMPORTED',
      entity: 'Import',
      summary: `${k} import (${file.originalname}): ${result.message}`,
      details: { file: file.originalname, mode: body?.mode, ...result.data, errors: undefined },
    });
    return result;
  }
}
