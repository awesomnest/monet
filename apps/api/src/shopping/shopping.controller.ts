import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import {
  CloneShoppingListDto,
  CreateShoppingListDto,
  CreateShoppingListItemDto,
  OptimizeShoppingListQueryDto,
  ShoppingListQueryDto,
  StartShoppingSessionDto,
  UpdateShoppingListDto,
  UpdateShoppingListItemDto,
} from './shopping.dto.js';
import { ShoppingService } from './shopping.service.js';

@Controller('shopping-lists')
@Roles('ADMIN', 'ADULT')
export class ShoppingController {
  constructor(private readonly shopping: ShoppingService) {}

  @Get()
  @Roles('ADMIN', 'ADULT', 'CHILD')
  list(@Query() query: ShoppingListQueryDto, @CurrentUser() actor: AuthUser) {
    return this.shopping.list(actor, query);
  }

  @Get(':id')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.shopping.get(id, actor);
  }

  @Post()
  create(@Body() dto: CreateShoppingListDto, @CurrentUser() actor: AuthUser) {
    return this.shopping.create(dto, actor.id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShoppingListDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.update(id, dto, actor.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.shopping.remove(id, actor.id);
  }

  @Post(':id/clone')
  clone(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloneShoppingListDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.clone(id, dto, actor.id);
  }

  @Post(':id/seed-from-event')
  seedFromEvent(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.shopping.seedFromEventHistory(id, actor.id);
  }

  @Get(':id/optimize')
  @Header('Cache-Control', 'no-store')
  optimize(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: OptimizeShoppingListQueryDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.optimize(id, query, actor.id);
  }

  @Post(':id/shop-session')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  startShopSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StartShoppingSessionDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.startSession(id, dto, actor);
  }

  @Delete(':id/shop-session')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  @HttpCode(204)
  endShopSession(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.endSession(id, actor.id);
  }

  @Post(':id/items')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  addItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShoppingListItemDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.addItem(id, dto, actor);
  }

  @Put(':id/items/:itemId')
  updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateShoppingListItemDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.updateItem(id, itemId, dto, actor.id);
  }

  @Delete(':id/items/:itemId')
  @HttpCode(204)
  removeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.shopping.removeItem(id, itemId, actor.id);
  }
}
