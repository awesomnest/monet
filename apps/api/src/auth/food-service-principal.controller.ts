import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { FoodServiceManagement, Roles } from './auth.guard.js';
import { CurrentUser, type AuthUser } from './current-user.js';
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
  constructor(private readonly principals: FoodServicePrincipalService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [FoodServicePrincipalDto] })
  list() {
    return this.principals.list();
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
