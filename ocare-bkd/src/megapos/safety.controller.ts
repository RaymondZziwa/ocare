import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync } from 'fs';
import type { Response } from 'express';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { PRIVATE_UPLOADS_DIR } from 'src/mobile/private-storage';
import { SafetyService } from './safety.service';

const RX_DIR = join(PRIVATE_UPLOADS_DIR, 'rx-register');

@Controller('api/safety')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SafetyController {
  constructor(
    private readonly safety: SafetyService,
    private readonly audit: AuditService,
  ) {}

  /** Cart check at the till: duplicates, interactions, Rx/controlled lines. */
  @Post('check')
  @HttpCode(HttpStatus.OK)
  check(@Body() dto: { itemIds: string[] }) {
    return this.safety.check(dto?.itemIds || []);
  }

  @Get('interactions')
  interactions(@Query('search') search?: string) {
    return this.safety.listInteractions(search);
  }

  @Put('interactions')
  @RequirePermission('manage_settings')
  saveInteraction(@Body() dto: any) {
    return this.safety.saveInteraction(dto);
  }

  @Delete('interactions/:id')
  @RequirePermission('manage_settings')
  deleteInteraction(@Param('id') id: string) {
    return this.safety.deleteInteraction(id);
  }

  @Get('register')
  @RequirePermission('view_rx_register')
  register(@Query() q: any) {
    return this.safety.register(q);
  }

  /** Photo of the prescription for a register entry (taken at the till). */
  @Post('register/:id/photo')
  @UseInterceptors(
    FileInterceptor('photo', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          mkdirSync(RX_DIR, { recursive: true });
          cb(null, RX_DIR);
        },
        filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase() || '.jpg'}`),
      }),
      limits: { fileSize: 8 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => cb(null, /^image\/|^application\/pdf$/.test(file.mimetype)),
    }),
  )
  async photo(@Req() req: any, @Param('id') id: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Take or choose a photo of the prescription.');
    const r = await this.safety.attachPhoto(id, file.filename);
    await this.audit.log(req, { action: 'RX_PHOTO_ADDED', entity: 'RxDispensing', entityId: id, summary: 'Prescription photo attached' });
    return r;
  }

  @Get('register/:id/photo')
  @RequirePermission('view_rx_register')
  async photoFile(@Param('id') id: string, @Res() res: Response) {
    const name = await this.safety.photoPath(id);
    const full = join(RX_DIR, name.replace(/[^a-zA-Z0-9._-]/g, ''));
    if (!existsSync(full)) throw new BadRequestException('Photo file is missing.');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(full);
  }

  @Get('recall')
  recall(@Query('batch') batch: string) {
    return this.safety.recall(batch);
  }
}
