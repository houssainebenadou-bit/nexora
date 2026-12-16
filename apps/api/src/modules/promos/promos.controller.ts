import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { PromosService } from './promos.service';
import { CreatePromoDto, UpdatePromoDto } from './promos.dto';
import { AuthContext, CurrentAuth, RequirePermission, Role } from '../common/common';

/**
 * Promo codes are pricing secrets: reads are MEMBER+ (VIEWER excluded,
 * unlike the generic 'read' permission) and writes are ADMIN+.
 *
 * Enforced by the 'promos:read' (MEMBER+) / 'promos:manage' (ADMIN+)
 * permissions in common.ts; assertRole below is defence in depth.
 */
function assertRole(auth: AuthContext, allowed: Role[]): void {
  if (!allowed.includes(auth.role)) {
    throw new ForbiddenException(
      `Your role (${auth.role}) does not allow this action.`,
    );
  }
}

const READ_ROLES: Role[] = ['MEMBER', 'ADMIN', 'OWNER'];
const WRITE_ROLES: Role[] = ['ADMIN', 'OWNER'];

@Controller('promo-codes')
export class PromosController {
  constructor(private readonly promos: PromosService) {}

  @RequirePermission('promos:read')
  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    assertRole(auth, READ_ROLES);
    return this.promos.list(auth.organizationId);
  }

  @RequirePermission('promos:read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    assertRole(auth, READ_ROLES);
    return this.promos.get(auth.organizationId, id);
  }

  @RequirePermission('promos:manage')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreatePromoDto) {
    assertRole(auth, WRITE_ROLES);
    return this.promos.create(auth.organizationId, dto, auth);
  }

  @RequirePermission('promos:manage')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdatePromoDto,
  ) {
    assertRole(auth, WRITE_ROLES);
    return this.promos.update(auth.organizationId, id, dto, auth);
  }

  @RequirePermission('promos:manage')
  @Delete(':id')
  remove(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    assertRole(auth, WRITE_ROLES);
    return this.promos.remove(auth.organizationId, id, auth);
  }
}
