import { BadRequestException, Body, Controller, Delete, Get, Post, Put, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { BrandingService, type BrandingInput } from './branding.service';

const LOGO_DIR = './uploads/branding';

@Controller('api/branding')
export class BrandingController {
  constructor(
    private readonly branding: BrandingService,
    private readonly audit: AuditService,
  ) {}

  /** Public: the sign-in page and receipts need the name, logo and colours. */
  @Get()
  get() {
    return this.branding.publicBranding();
  }

  @Get('settings')
  @UseGuards(JwtAuthGuard)
  settings() {
    return this.branding.settings();
  }

  @Put()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('manage_settings')
  async update(@Req() req: any, @Body() dto: BrandingInput) {
    const result = await this.branding.update(dto);
    await this.audit.log(req, { action: 'SETTINGS_CHANGED', entity: 'Company', summary: 'Updated branding / settings', details: dto });
    return result;
  }

  @Post('logo')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('manage_settings')
  @UseInterceptors(
    FileInterceptor('logo', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          mkdirSync(LOGO_DIR, { recursive: true });
          cb(null, LOGO_DIR);
        },
        filename: (_req, file, cb) => cb(null, `logo-${randomUUID()}${extname(file.originalname).toLowerCase() || '.png'}`),
      }),
      limits: { fileSize: 2 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => cb(null, /^image\/(png|jpe?g|webp|svg\+xml)$/.test(file.mimetype)),
    }),
  )
  async uploadLogo(@Req() req: any, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Upload a PNG, JPG, WEBP or SVG logo under 2 MB.');
    const result = await this.branding.setLogo(`uploads/branding/${file.filename}`);
    await this.audit.log(req, { action: 'SETTINGS_CHANGED', entity: 'Company', summary: 'Changed the logo' });
    return { ...result, message: 'Logo updated' };
  }

  @Delete('logo')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('manage_settings')
  removeLogo() {
    return this.branding.setLogo(null);
  }
}
