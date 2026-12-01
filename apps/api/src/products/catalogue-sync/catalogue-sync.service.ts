import {
  BadRequestException, ConflictException, HttpException, HttpStatus,
  Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.module.js';
import { RedisService } from '../../redis/redis.module.js';
import {
  CATALOGUE_MAX_BYTES, nameOf, parseDocument, same, type Document, type Entry, type EntryKind,
} from './catalogue-document.js';
import { CatalogueGit, type CatalogueSource } from './catalogue-git.js';
import { mergePlan, sendableDocument, type CatalogueRecord, type Choice, type MergeEntry } from './catalogue-merge.js';
import type { ConfirmCatalogueDto } from './catalogue-sync.dto.js';

const SETTING = 'catalogueSync';
const PREVIEW_SECONDS = 900;
const version = (data: string) => createHash('sha256').update(data).digest('hex');

interface Snapshot {
  records: CatalogueRecord[];
  links: { sourceKey: string; kind: string; entityId: string; base: Prisma.JsonValue }[];
  bases: Map<string, Entry>;
  commit: Prisma.JsonValue | undefined;
  digest: string;
}
type Preview =
  | { kind: 'pull'; source: CatalogueSource; digest: string; choices?: Choice[] }
  | { kind: 'share'; source: CatalogueSource | null; document: Document; digest: string };

@Injectable()
export class CatalogueSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly git: CatalogueGit,
  ) {}

  status() {
    return this.git.status();
  }

  private async limit(actorId: string) {
    const key = `monet:catalogue:limit:${actorId}`;
    const count = await this.redis.client.eval(
      'local n = redis.call("INCR", KEYS[1]); if n == 1 then redis.call("EXPIRE", KEYS[1], 60); end; return n',
      1, key,
    ).catch(() => { throw new ServiceUnavailableException(); });
    if (Number(count) > 20) throw new HttpException({ error: 'RATE_LIMITED', retryAfterSeconds: 60 }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private previewKey(actorId: string, previewId: string) {
    return `monet:catalogue:preview:${actorId}:${previewId}`;
  }

  private store(actorId: string, id: string, preview: Preview) {
    return this.redis.client.set(this.previewKey(actorId, id), JSON.stringify(preview), 'EX', PREVIEW_SECONDS);
  }

  private async preview(actorId: string, id: string): Promise<Preview> {
    const value = await this.redis.client.get(this.previewKey(actorId, id));
    if (!value) throw new NotFoundException('CATALOGUE_PREVIEW_EXPIRED');
    return JSON.parse(value) as Preview;
  }

  private async snapshot(db: Prisma.TransactionClient): Promise<Snapshot> {
    const orderBy = { id: 'asc' } as const;
    const links = await db.catalogueSyncEntry.findMany({ orderBy: { sourceKey: 'asc' } });
    const keys = new Map(links.map((link) => [`${link.kind}:${link.entityId}`, link.sourceKey]));
    const key = (kind: EntryKind, id: string) => keys.get(`${kind}:${id}`) ?? `${kind}:${id}`;
    const linked = (kind: EntryKind, id: string | null) => id ? key(kind, id) : null;
    const records: CatalogueRecord[] = [];
    for (const row of await db.category.findMany({ orderBy })) {
      records.push({ id: row.id, active: !row.deletedAt, entry: {
        kind: 'category', key: key('category', row.id), nameSk: row.nameSk, nameEn: row.nameEn,
        order: row.sortOrder, parent: linked('category', row.parentId),
      } });
    }
    for (const row of await db.brand.findMany({ orderBy })) {
      records.push({ id: row.id, active: true, entry: { kind: 'brand', key: key('brand', row.id), name: row.name } });
    }
    const products = await db.product.findMany({ orderBy });
    const activeProducts = new Set(products.filter(({ isActive }) => isActive).map(({ id }) => id));
    for (const row of products) {
      records.push({ id: row.id, active: row.isActive, entry: {
        kind: 'product', key: key('product', row.id), name: row.name, brand: linked('brand', row.brandId),
        category: linked('category', row.categoryId), unit: row.defaultUnit,
      } });
    }
    for (const row of await db.productVariant.findMany({ orderBy })) {
      records.push({ id: row.id, active: activeProducts.has(row.productId), entry: {
        kind: 'variant', key: key('variant', row.id), name: row.name, product: key('product', row.productId),
        size: row.sizeAmount.toFixed(3), unit: row.sizeUnit, barcode: row.barcode,
      } });
    }
    for (const row of await db.itemMapping.findMany({ orderBy, include: { merchant: { select: { ico: true } } } })) {
      if (row.merchantId && !/^\d{8}$/.test(row.merchant?.ico ?? '')) continue;
      records.push({ id: row.id, manual: row.source === 'MANUAL', active: activeProducts.has(row.productId), entry: {
        kind: 'mapping', key: key('mapping', row.id), name: row.normalizedName, shop: row.merchant?.ico ?? null,
        product: key('product', row.productId), variant: linked('variant', row.productVariantId),
      } });
    }
    const setting = await db.setting.findUnique({ where: { key: SETTING } });
    const commit = setting?.value;
    return {
      records, links, commit,
      bases: new Map(links.map((link) => [link.sourceKey, link.base as Entry])),
      digest: version(JSON.stringify([records, links, commit])),
    };
  }

  private snapshotForPreview() {
    return this.prisma.$transaction((tx) => this.snapshot(tx), { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  }

  private pullView(id: string, source: CatalogueSource, plan: MergeEntry[], reviewed: boolean) {
    const changes = plan.map(({ remote, local, base, change, action, reason, candidates, effectiveChange }) => ({
      key: remote.key, name: nameOf(remote), kind: remote.kind, remote, local, base, change, action, reason, candidates, effectiveChange,
    }));
    const counts = Object.fromEntries(['ADD', 'UPDATE', 'UNCHANGED', 'KEEP_LOCAL', 'CONFLICT', 'SKIP']
      .map((kind) => [kind, changes.filter((row) => row.change === kind).length]));
    return { previewId: id, commit: source.commit, counts, changes, reviewed };
  }

  async pullPreview(actorId: string, file?: Buffer) {
    await this.limit(actorId);
    const source = file ? { document: parseDocument(file.toString('utf8')), commit: version(file.toString('utf8')) } : await this.git.pull();
    const snap = await this.snapshotForPreview();
    const id = randomUUID();
    await this.store(actorId, id, { kind: 'pull', source, digest: snap.digest });
    return this.pullView(id, source, mergePlan(source.document, snap.records, snap.bases, new Map()), false);
  }

  async refinePreview(dto: ConfirmCatalogueDto, actorId: string) {
    await this.limit(actorId);
    const loaded = await this.preview(actorId, dto.previewId);
    if (loaded.kind !== 'pull') throw new BadRequestException('INVALID_CATALOGUE_PREVIEW');
    const snap = await this.snapshotForPreview();
    if (loaded.digest !== snap.digest) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
    const initial = mergePlan(loaded.source.document, snap.records, snap.bases, new Map());
    const conflicts = new Map(initial.filter((row) => row.change === 'CONFLICT').map((row) => [row.remote.key, row]));
    const defaults = initial.flatMap((row) => row.reason === 'EDIT' && dto.conflictDefault
      ? [{ key: row.remote.key, action: dto.conflictDefault }] : []);
    const choices = new Map<string, Choice>(defaults.map((choice) => [choice.key, choice]));
    for (const choice of dto.choices ?? []) {
      const row = conflicts.get(choice.key);
      if (!row || (choice.action === 'ADOPT' && !row.candidates?.some(({ id }) => id === choice.entityId)) ||
        (row.reason === 'ADOPTION' && choice.action !== 'ADOPT' && choice.action !== 'SKIP')) {
        throw new BadRequestException('INVALID_CATALOGUE_CHOICE');
      }
      choices.set(choice.key, choice);
    }
    const plan = mergePlan(loaded.source.document, snap.records, snap.bases, choices);
    await this.store(actorId, dto.previewId, { ...loaded, choices: [...choices.values()] });
    return this.pullView(dto.previewId, loaded.source, plan, true);
  }

  async apply(id: string, actorId: string) {
    await this.limit(actorId);
    const preview = await this.preview(actorId, id);
    if (preview.kind !== 'pull') throw new BadRequestException('INVALID_CATALOGUE_PREVIEW');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('monet catalogue sync'))::text`;
        await tx.$executeRaw`LOCK TABLE brands, item_mappings IN SHARE ROW EXCLUSIVE MODE`;
        const snap = await this.snapshot(tx);
        if (preview.digest !== snap.digest) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
        const choices = new Map(preview.choices?.map((choice) => [choice.key, choice]));
        const plan = mergePlan(preview.source.document, snap.records, snap.bases, choices);
        const local = new Map(snap.records.filter((row) => row.active).map(({ id, entry }) => [entry.key, id]));
        let changes = 0;
        let links = 0;
        const removed = new Map(snap.links.map((link) => [link.sourceKey, link]));
        for (const row of plan) {
          if (row.action === 'SKIP') continue;
          let entityId = row.record?.id;
          if (row.action === 'ADD' || row.action === 'UPDATE') {
            entityId = await this.write(row.remote, entityId, local, actorId, tx);
            changes++;
          }
          if (!entityId) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
          local.set(row.remote.key, entityId);
          const before = removed.get(row.remote.key);
          if (!before || before.entityId !== entityId || !same(before.base, row.remote)) {
            const values = { kind: row.remote.kind, entityId, base: row.remote, syncedAt: new Date() };
            await tx.catalogueSyncEntry.upsert({
              where: { sourceKey: row.remote.key }, create: { sourceKey: row.remote.key, ...values }, update: values,
            });
            links++;
          }
        }
        const commit = preview.source.commit;
        if (changes) await this.validateLocalCategories(tx);
        if (commit !== snap.commit) await tx.setting.upsert({ where: { key: SETTING }, create: { key: SETTING, value: commit }, update: { value: commit } });
        if (changes || links || commit !== snap.commit) await this.audit.record({
          actorId, entityType: 'catalogue_sync', entityId: id, action: 'catalogue_sync.pull',
          after: { commit, changes, links, skipped: plan.filter((row) => row.action === 'SKIP').length },
        }, tx);
        return { id, commit, changed: changes, linked: links };
      }, { isolationLevel: 'Serializable', timeout: 30_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2034', 'P2002', 'P2003', 'P2025'].includes(error.code)) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
      throw error;
    }
  }

  private async validateLocalCategories(tx: Prisma.TransactionClient) {
    const rows = await tx.category.findMany({ where: { deletedAt: null }, select: { id: true, parentId: true } });
    const byId = new Map(rows.map((row) => [row.id, row.parentId]));
    for (const row of rows) {
      let depth = 1;
      let parent = row.parentId;
      while (parent) {
        if (++depth > 3 || !byId.has(parent)) throw new ConflictException('CATALOGUE_CATEGORY_DEPTH');
        parent = byId.get(parent) ?? null;
      }
    }
  }

  private async write(entry: Entry, id: string | undefined, ids: Map<string, string>, actorId: string, tx: Prisma.TransactionClient) {
    const ref = (key: string): string => {
      const value = ids.get(key);
      if (!value) throw new ConflictException('CATALOGUE_DEPENDENCY_UNAVAILABLE');
      return value;
    };
    const optional = (key: string | null) => key ? ref(key) : null;
    switch (entry.kind) {
      case 'category': {
        const data = { nameEn: entry.nameEn, nameSk: entry.nameSk, parentId: optional(entry.parent), sortOrder: entry.order };
        return (id ? await tx.category.update({ where: { id }, data }) : await tx.category.create({ data })).id;
      }
      case 'brand': {
        const data = { name: entry.name };
        return (id ? await tx.brand.update({ where: { id }, data }) : await tx.brand.create({ data })).id;
      }
      case 'product': {
        const data = { name: entry.name, brandId: optional(entry.brand), categoryId: optional(entry.category), defaultUnit: entry.unit };
        return (id ? await tx.product.update({ where: { id }, data }) : await tx.product.create({ data })).id;
      }
      case 'variant': {
        const productId = ref(entry.product);
        const data = { productId, name: entry.name, sizeAmount: entry.size, sizeUnit: entry.unit, barcode: entry.barcode };
        return (id ? await tx.productVariant.update({ where: { id }, data }) : await tx.productVariant.create({ data })).id;
      }
      case 'mapping': {
        const merchant = entry.shop ? await tx.merchant.upsert({
          where: { ico: entry.shop }, create: { ico: entry.shop, name: entry.shop }, update: {},
        }) : null;
        const productId = ref(entry.product);
        const productVariantId = optional(entry.variant);
        if (productVariantId && !await tx.productVariant.count({ where: { id: productVariantId, productId } })) {
          throw new ConflictException('CATALOGUE_DEPENDENCY_UNAVAILABLE');
        }
        const data = {
          merchantId: merchant?.id ?? null, normalizedName: entry.name, productId, productVariantId,
          source: 'RULE' as const, confirmedBy: actorId,
        };
        const atKey = await tx.itemMapping.findFirst({ where: { merchantId: data.merchantId, normalizedName: data.normalizedName } });
        if (atKey && atKey.id !== id) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
        return (id ? await tx.itemMapping.update({ where: { id }, data }) : await tx.itemMapping.create({ data })).id;
      }
    }
  }

  async sharePreview(actorId: string, fileOnly: boolean) {
    await this.limit(actorId);
    const source = !fileOnly && this.git.status().runtime ? await this.git.pull() : null;
    const snap = await this.snapshotForPreview();
    const document = sendableDocument(source?.document ?? null, snap.records, snap.bases);
    const serialized = JSON.stringify(document, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > CATALOGUE_MAX_BYTES) throw new BadRequestException('CATALOGUE_TOO_LARGE');
    const validated = parseDocument(serialized);
    const baseline = new Map(source?.document.entries.map((entry) => [entry.key, entry]));
    const changes = validated.entries
      .filter((entry) => !same(baseline.get(entry.key), entry))
      .map((entry) => ({ key: entry.key, name: nameOf(entry), kind: entry.kind, previous: baseline.get(entry.key), entry }));
    const id = randomUUID();
    await this.store(actorId, id, { kind: 'share', source, document: validated, digest: snap.digest });
    return { previewId: id, commit: source?.commit ?? null, canOpenPr: this.git.status().canOpenPr && Boolean(source?.git) && changes.length > 0, document: validated, changes };
  }

  async sharePr(id: string, actorId: string) {
    await this.limit(actorId);
    const preview = await this.preview(actorId, id);
    if (preview.kind !== 'share' || !preview.source || !preview.source.git) throw new ConflictException('CATALOGUE_PR_UNAVAILABLE');
    if ((await this.snapshotForPreview()).digest !== preview.digest) throw new ConflictException('CATALOGUE_PREVIEW_CHANGED');
    if (same(preview.document, preview.source.document)) throw new ConflictException('CATALOGUE_NO_CHANGES');
    const lock = `monet:catalogue:share:${id}`;
    const token = randomUUID();
    if (!await this.redis.client.set(lock, token, 'EX', 120, 'NX')) throw new ConflictException('CATALOGUE_SHARE_IN_PROGRESS');
    try {
      const existing = await this.prisma.auditLog.findFirst({
        where: { actorId, entityType: 'catalogue_sync', entityId: id, action: 'catalogue_sync.share' },
      });
      if (existing?.after && typeof existing.after === 'object' && !Array.isArray(existing.after) && typeof existing.after.url === 'string') {
        return { id, url: existing.after.url };
      }
      const url = await this.git.openPr(id, preview.document, preview.source);
      await this.audit.record({
        actorId, entityType: 'catalogue_sync', entityId: id, action: 'catalogue_sync.share',
        after: { url, commit: preview.source.commit, entries: preview.document.entries.length },
      });
      return { id, url };
    } finally {
      await this.redis.client.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end; return 0',
        1, lock, token,
      ).catch(() => undefined);
    }
  }
}
