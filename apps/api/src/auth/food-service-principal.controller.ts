import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { FoodServiceManagement, Roles } from './auth.guard.js';
import { CurrentUser, type AuthUser } from './current-user.js';
import { FoodServiceCategoryDto, SetFoodServiceCategoryApprovalDto } from './food-service-category.dto.js';
import { FoodServiceCategoryService } from './food-service-category.service.js';
import { FoodServicePrincipalService } from './food-service-principal.service.js';

class IssueFoodServicePrincipalDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;
}

class FoodServicePrincipalDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ['food.read'] })
  scope!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  rotatedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt!: Date | null;
}

class IssuedFoodServicePrincipalDto extends FoodServicePrincipalDto {
  @ApiProperty({ description: 'Bearer credential returned only on issuance or rotation.' })
  token!: string;
}

@Controller('admin/service-principals/food')
@FoodServiceManagement()
@Roles('ADMIN')
export class FoodServicePrincipalController {
  constructor(
    private readonly principals: FoodServicePrincipalService,
    private readonly categories: FoodServiceCategoryService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [FoodServicePrincipalDto] })
  list() {
    return this.principals.list();
  }

  @Get('categories')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List live categories and their food service approvals' })
  @ApiOkResponse({ type: [FoodServiceCategoryDto] })
  listCategories() {
    return this.categories.list();
  }

  @Put('categories/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Set food service approval for one category' })
  @ApiNoContentResponse({ description: 'Approval set to the requested state.' })
  @ApiNotFoundResponse({ description: 'The service is disabled or the category does not exist or is deleted.' })
  setCategoryApproval(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetFoodServiceCategoryApprovalDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.categories.setApproval(id, dto.approved, actor.id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: IssuedFoodServicePrincipalDto })
  issue(@Body() dto: IssueFoodServicePrincipalDto, @CurrentUser() actor: AuthUser) {
    return this.principals.issue(dto.name, actor.id);
  }

  @Post(':id/rotate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IssuedFoodServicePrincipalDto })
  rotate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.principals.rotate(id, actor.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.principals.revoke(id, actor.id);
  }
}
