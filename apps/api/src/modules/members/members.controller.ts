import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { MembersService, OrganizationService } from './members.service';
import {
  AddMemberDto,
  UpdateMemberRoleDto,
  UpdateOrganizationDto,
  UpdateOrganizationSettingsDto,
} from './members.dto';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    return this.members.list(auth.organizationId);
  }

  @RequirePermission('members:add')
  @Post()
  add(@CurrentAuth() auth: AuthContext, @Body() dto: AddMemberDto) {
    return this.members.add(auth, dto);
  }

  @RequirePermission('members:role-change')
  @Patch(':userId')
  updateRole(
    @CurrentAuth() auth: AuthContext,
    @Param('userId') userId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.members.updateRole(auth, userId, dto.role);
  }

  @RequirePermission('members:remove')
  @Delete(':userId')
  remove(@CurrentAuth() auth: AuthContext, @Param('userId') userId: string) {
    return this.members.remove(auth, userId);
  }
}

@Controller('organization')
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @RequirePermission('read')
  @Get()
  get(@CurrentAuth() auth: AuthContext) {
    return this.organization.get(auth.organizationId);
  }

  @RequirePermission('organization:update')
  @Patch()
  update(@CurrentAuth() auth: AuthContext, @Body() dto: UpdateOrganizationDto) {
    return this.organization.update(auth.organizationId, dto.name, auth);
  }
}

/** Legal profile / invoice identity (ADMIN+OWNER for writes). */
@Controller('organizations/current')
export class OrganizationSettingsController {
  constructor(private readonly organization: OrganizationService) {}

  @RequirePermission('read')
  @Get('settings')
  getSettings(@CurrentAuth() auth: AuthContext) {
    return this.organization.getSettings(auth.organizationId);
  }

  @RequirePermission('organization:settings')
  @Patch('settings')
  updateSettings(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: UpdateOrganizationSettingsDto,
  ) {
    return this.organization.updateSettings(auth, dto);
  }
}
