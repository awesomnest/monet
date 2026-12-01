import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { AllowBootstrap, Roles } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/current-user.js';
import { CreatePersonDto, CreateUserDto, SetPasswordDto, UpdatePersonDto, UpdateUserDto } from './users.dto.js';
import { UsersService } from './users.service.js';

@Controller('users')
@Roles('ADMIN')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list() {
    return this.users.list();
  }

  @Post()
  @AllowBootstrap()
  create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser) {
    return this.users.create(dto, actor.bootstrap ? null : actor.id);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() actor: AuthUser) {
    return this.users.update(id, dto, actor.id);
  }

  @Post(':id/password')
  @HttpCode(204)
  setPassword(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetPasswordDto, @CurrentUser() actor: AuthUser) {
    return this.users.setPassword(id, dto, actor.id);
  }
}

/** Persons are household members and beneficiaries. ADULT users can read them (to pick a beneficiary). */
@Controller('persons')
export class PersonsController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Roles('ADMIN', 'ADULT')
  list() {
    return this.users.listPersons();
  }

  /** Names only, so a CHILD can pick a beneficiary when uploading a receipt. */
  @Get('names')
  @Roles('ADMIN', 'ADULT', 'CHILD')
  names() {
    return this.users.listPersonNames();
  }

  @Post()
  @Roles('ADMIN')
  create(@Body() dto: CreatePersonDto, @CurrentUser() actor: AuthUser) {
    return this.users.createPerson(dto, actor.id);
  }

  @Put(':id')
  @Roles('ADMIN')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePersonDto, @CurrentUser() actor: AuthUser) {
    return this.users.updatePerson(id, dto, actor.id);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.users.deletePerson(id, actor.id);
  }
}
