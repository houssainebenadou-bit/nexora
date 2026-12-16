/** Dependencies threaded through the returns/* functions
 * (split from returns.service.ts). */
import { PrismaService } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';

export interface ReturnsDeps {
  prisma: PrismaService;
  audit: AuditService;
  alerts: AlertsService;
}
