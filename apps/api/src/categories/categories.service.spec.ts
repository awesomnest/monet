import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CategoriesService } from './categories.service.js';

interface Row {
  id: string;
  nameSk: string;
  nameEn: string;
  parentId: string | null;
  sortOrder: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeTx(initial: Omit<Row, 'sortOrder' | 'deletedAt' | 'createdAt' | 'updatedAt'>[]) {
  let seq = 1;
  const rows: Row[] = initial.map((row, index) => ({
    ...row,
    sortOrder: index + 1,
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  }));

  const tx = {
    $executeRaw: vi.fn(async () => 0),
    category: {
      findMany: vi.fn(async ({ where }: { where?: { deletedAt?: null } } = {}) =>
        rows.filter((row) => (where?.deletedAt === null ? row.deletedAt === null : true)),
      ),
      create: vi.fn(async ({ data }: { data: { parentId: string | null; nameSk: string; nameEn: string } }) => {
        const created: Row = {
          id: `00000000-0000-7000-8000-${String(seq++).padStart(12, '0')}`,
          parentId: data.parentId,
          nameSk: data.nameSk,
          nameEn: data.nameEn,
          sortOrder: rows.length + 1,
          deletedAt: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        };
        rows.push(created);
        return created;
      }),
    },
  };

  return { rows, tx: tx as unknown as Prisma.TransactionClient };
}

describe('CategoriesService.findOrCreateFromAi', () => {
  it('creates missing intermediate parents cleanly within 3 levels', async () => {
    const { rows, tx } = makeTx([
      { id: 'root-food', nameSk: 'Potraviny', nameEn: 'Groceries', parentId: null },
    ]);
    const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
    const service = new CategoriesService({} as never, audit);

    const leafId = await service.findOrCreateFromAi(
      {
        name: 'Tvaroh',
        nameSk: 'Tvaroh',
        nameEn: 'Curd Cheese',
        parentName: 'Potraviny > Mliečne výrobky',
      },
      'actor-1',
      tx,
    );

    const dairy = rows.find((row) => row.nameSk === 'Mliečne výrobky');
    const curd = rows.find((row) => row.id === leafId);
    expect(dairy).toMatchObject({ nameSk: 'Mliečne výrobky', nameEn: 'Dairy', parentId: 'root-food' });
    expect(curd).toMatchObject({ nameSk: 'Tvaroh', nameEn: 'Curd Cheese', parentId: dairy!.id });
    expect((audit.record as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(2);
  });

  it('caps ancestor chains at depth 3 when a 3rd-level category is supplied as parent', async () => {
    const { rows, tx } = makeTx([
      { id: 'root-food', nameSk: 'Potraviny', nameEn: 'Groceries', parentId: null },
      { id: 'lvl2-dairy', nameSk: 'Mliečne výrobky', nameEn: 'Dairy', parentId: 'root-food' },
      { id: 'lvl3-cheese', nameSk: 'Syry', nameEn: 'Cheese', parentId: 'lvl2-dairy' },
    ]);
    const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
    const service = new CategoriesService({} as never, audit);

    const createdId = await service.findOrCreateFromAi(
      {
        nameSk: 'Zrejúce syry',
        nameEn: 'Aged Cheese',
        parentName: 'Potraviny > Mliečne výrobky > Syry',
      },
      'actor-1',
      tx,
    );

    const created = rows.find((row) => row.id === createdId);
    expect(created).toMatchObject({ parentId: 'lvl2-dairy', nameSk: 'Zrejúce syry', nameEn: 'Aged Cheese' });
  });

  it('matches an existing category even when AI echoes a full Parent > Leaf / Bilingual string', async () => {
    const { rows, tx } = makeTx([
      { id: 'root-food', nameSk: 'Potraviny', nameEn: 'Groceries', parentId: null },
      { id: 'lvl2-dairy', nameSk: 'Mliečne výrobky', nameEn: 'Dairy', parentId: 'root-food' },
      { id: 'lvl3-cheese', nameSk: 'Syry', nameEn: 'Cheese', parentId: 'lvl2-dairy' },
    ]);
    const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
    const service = new CategoriesService({} as never, audit);

    const id = await service.findOrCreateFromAi(
      { name: 'Potraviny > Mliečne výrobky > Syry / Cheese' },
      'actor-1',
      tx,
    );

    expect(id).toBe('lvl3-cheese');
    expect(rows).toHaveLength(3);
  });
});
