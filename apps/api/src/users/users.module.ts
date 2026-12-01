import { Module } from '@nestjs/common';
import { PersonsController, UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({ controllers: [UsersController, PersonsController], providers: [UsersService] })
export class UsersModule {}
