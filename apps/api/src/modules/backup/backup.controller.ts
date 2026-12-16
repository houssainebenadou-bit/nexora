import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { BackupService } from './backup.service';
import { ExportBackupDto, ImportBackupDto } from './backup.dto';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

/** OWNER only (backup:manage). Import creates a NEW organization. */
@Controller('backup')
export class BackupController {
  constructor(private readonly backup: BackupService) {}

  @RequirePermission('backup:manage')
  @Get('export')
  export(@CurrentAuth() auth: AuthContext, @Query() query: ExportBackupDto) {
    return this.backup.export(auth, query.includeAudit === 'true');
  }

  @RequirePermission('backup:manage')
  @HttpCode(200)
  @Post('import')
  import(@CurrentAuth() auth: AuthContext, @Body() dto: ImportBackupDto) {
    return this.backup.import(auth, dto.backup);
  }
}
