import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto, UpdateCategoryDto } from './categories.dto';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    return this.categories.list(auth.organizationId);
  }

  @RequirePermission('categories:manage')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateCategoryDto) {
    return this.categories.create(auth.organizationId, dto, auth);
  }

  @RequirePermission('categories:manage')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
  ) {
    return this.categories.update(auth.organizationId, id, dto, auth);
  }

  @RequirePermission('categories:manage')
  @Delete(':id')
  remove(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.categories.remove(auth.organizationId, id, auth);
  }
}
