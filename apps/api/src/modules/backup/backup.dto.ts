import { IsIn, IsObject, IsOptional } from 'class-validator';

export class ExportBackupDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  includeAudit?: string;
}

export class ImportBackupDto {
  /** The backup object produced by GET /backup/export (validated in
   *  the service so errors can name the exact problem). */
  @IsObject()
  backup!: Record<string, unknown>;
}
