import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { hashPassword } from '../auth/crypto.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import type { CreatePersonDto, CreateUserDto, SetPasswordDto, UpdatePersonDto, UpdateUserDto } from './users.dto.js';

const userView = {
  id: true,
  email: true,
  role: true,
  locale: true,
  isActive: true,
  mustChangePassword: true,
  createdAt: true,
  updatedAt: true,
  person: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.user.findMany({ select: userView, orderBy: { createdAt: 'asc' } });
  }

  async create(dto: CreateUserDto, actorId: string | null) {
    const email = dto.email.toLowerCase();
    const passwordHash = await hashPassword(dto.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            passwordHash,
            role: dto.role,
            locale: dto.locale ?? 'sk',
            // If the admin assigned a temp password on behalf of someone else, force a change.
            // If the caller set their own password (bootstrap workflow), no change is required.
            mustChangePassword: dto.mustChangePassword ?? (actorId !== null),
          },
        });
        if (dto.personId) {
          const person = await tx.person.findUnique({ where: { id: dto.personId } });
          if (!person || person.userId) throw new ConflictException();
          await tx.person.update({ where: { id: person.id }, data: { userId: user.id } });
        } else {
          await tx.person.create({ data: { name: dto.personName ?? email.split('@')[0]!, userId: user.id } });
        }
        const view = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: userView });
        await this.audit.record({ actorId, entityType: 'user', entityId: user.id, action: 'user.create', after: view }, tx);
        return view;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException();
      throw e;
    }
  }

  async update(id: string, dto: UpdateUserDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id }, select: userView });
      if (!before) throw new NotFoundException();

      const losesAdmin =
        before.role === 'ADMIN' &&
        before.isActive &&
        ((dto.role !== undefined && dto.role !== 'ADMIN') || dto.isActive === false);
      if (losesAdmin) await this.assertAnotherActiveAdmin(tx, id);

      const after = await tx.user.update({ where: { id }, data: dto, select: userView });
      // Deactivating a user or changing the role ends their sessions.
      if (dto.isActive === false || (dto.role && dto.role !== before.role)) {
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await this.audit.record({ actorId, entityType: 'user', entityId: id, action: 'user.update', before, after }, tx);
      return after;
    });
  }

  async setPassword(id: string, dto: SetPasswordDto, actorId: string): Promise<void> {
    const passwordHash = await hashPassword(dto.password);
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id } });
      if (!user) throw new NotFoundException();
      await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true } });
      await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record({ actorId, entityType: 'user', entityId: id, action: 'user.password_reset' }, tx);
    });
  }

  /** At least one active ADMIN must always remain, or nobody could manage the system. */
  private async assertAnotherActiveAdmin(tx: Pick<PrismaClient, 'user'>, excludeId: string): Promise<void> {
    const others = await tx.user.count({ where: { role: 'ADMIN', isActive: true, id: { not: excludeId } } });
    if (others === 0) throw new ConflictException();
  }

  // --- persons -------------------------------------------------------------------------------

  listPersons() {
    return this.prisma.person.findMany({ orderBy: { name: 'asc' } });
  }

  listPersonNames() {
    return this.prisma.person.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  createPerson(dto: CreatePersonDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const person = await tx.person.create({ data: { name: dto.name.trim() } });
      await this.audit.record({ actorId, entityType: 'person', entityId: person.id, action: 'person.create', after: person }, tx);
      return person;
    });
  }

  updatePerson(id: string, dto: UpdatePersonDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.person.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      const after = await tx.person.update({
        where: { id },
        data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}) },
      });
      await this.audit.record({ actorId, entityType: 'person', entityId: id, action: 'person.update', before, after }, tx);
      return after;
    });
  }

  async deletePerson(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const person = await tx.person.findUnique({ where: { id } });
      if (!person) throw new NotFoundException();

      // Cannot delete a person that is the login identity of a user.
      if (person.userId) throw new UnprocessableEntityException('PERSON_HAS_USER');

      // Cannot delete a person with linked financial data (all FKs are nullable but data must stay consistent).
      const [accounts, cards, transactions, receipts, batches] = await Promise.all([
        tx.accountOwner.count({ where: { personId: id } }),
        tx.paymentInstrumentPerson.count({ where: { personId: id } }),
        tx.transaction.count({ where: { OR: [{ beneficiaryId: id }, { payerPersonId: id }] } }),
        tx.receipt.count({ where: { OR: [{ beneficiaryId: id }, { payerPersonId: id }] } }),
        tx.receiptImportBatch.count({ where: { OR: [{ beneficiaryId: id }, { payerPersonId: id }] } }),
      ]);
      if (accounts + cards + transactions + receipts + batches > 0) throw new UnprocessableEntityException('PERSON_HAS_DATA');

      await tx.person.delete({ where: { id } });
      await this.audit.record({ actorId, entityType: 'person', entityId: id, action: 'person.delete', before: person }, tx);
    });
  }
}
