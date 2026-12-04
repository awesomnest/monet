import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { aiSuggestionsEnabled } from '../ai/ai-settings.js';
import { suggestionSchema } from '../ai/product-suggestion.js';
import { CategoriesService } from '../categories/categories.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { InboxService } from '../inbox/inbox.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { normalizeName } from '../products/item-mappings.service.js';
import { ProductVariantsService } from '../products/product-variants.service.js';
import { ProductsService } from '../products/products.service.js';
import type { ClassifyReceiptItemDto, MappingScope } from './receipt-classification.dto.js';
import { ReceiptsService } from './receipts.service.js';

const lineContext = {
  receipt: { select: {
    merchantId: true, accountId: true, merchant: { select: { name: true } }, issuedAt: true,
    occurredOn: true, transaction: { select: { id: true } },
  } },
} as const;

@Injectable()
export class ReceiptClassificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly categories: CategoriesService,
    private readonly receipts: ReceiptsService,
    private readonly inbox: InboxService,
    private readonly products: ProductsService,
    private readonly variants: ProductVariantsService,
  ) {}

  private async editableLine(id: string, actorId: string, tx: Prisma.TransactionClient) {
    const anchor = await tx.receiptItem.findUnique({ where: { id }, include: lineContext });
    if (!anchor || anchor.kind !== 'ITEM' || !anchor.receipt.merchantId) {
      throw new NotFoundException('RECEIPT_ITEM_NOT_FOUND');
    }
    const scopeIds = await this.access.scope(actorId, tx);
    this.access.requireWrite(scopeIds, anchor.receipt.accountId);
    return { anchor, scopeIds };
  }

  private async suggestionFor(id: string, tx: Prisma.TransactionClient) {
    const aiEnabled = await aiSuggestionsEnabled(tx);
    if (!aiEnabled) return { aiEnabled, suggestion: null };
    const ready = await tx.inboxItem.findFirst({ where: { type: 'AI_SUGGESTION', entityId: id, status: 'OPEN' } });
    const proposal = suggestionSchema.safeParse(ready?.payload);
    if (!ready || !proposal.success) return { aiEnabled, suggestion: null };
    const { productId } = proposal.data;
    const product = productId ? await tx.product.findUnique({
      where: { id: productId, isActive: true }, select: { name: true },
    }) : null;
    const productName = productId ? product?.name : proposal.data.productName;
    return { aiEnabled, suggestion: productName ? { ...proposal.data, id: ready.id, productName } : null };
  }

  async suggestion(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.editableLine(id, actorId, tx);
      return this.suggestionFor(id, tx);
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async context(id: string, scope: MappingScope, history: boolean, actorId: string, tx: Prisma.TransactionClient) {
    const { anchor, scopeIds } = await this.editableLine(id, actorId, tx);
    const name = normalizeName(anchor.rawName);
    const merchantId = scope === 'SHOP' ? anchor.receipt.merchantId : null;
    const [candidates, rules, ai] = await Promise.all([
      tx.receiptItem.findMany({
        where: {
          kind: 'ITEM',
          receipt: { ...(merchantId ? { merchantId } : {}), ...readableReceipts(scopeIds.write) },
          ...(!history ? { OR: [{ productId: null }, { id }] } : {}),
        },
        include: lineContext,
        orderBy: { id: 'asc' },
      }),
      tx.itemMapping.findMany({
        where: { normalizedName: name, ...(merchantId ? { merchantId } : {}) },
        orderBy: { id: 'asc' },
        select: { id: true, merchantId: true, updatedAt: true, product: { select: { isActive: true } } },
      }),
      this.suggestionFor(id, tx),
    ]);
    const shadowed = new Set(rules.flatMap((rule) => rule.merchantId && rule.product.isActive ? [rule.merchantId] : []));
    const matching = candidates.filter((line) =>
      normalizeName(line.rawName) === name && (scope === 'SHOP' || !shadowed.has(line.receipt.merchantId!)),
    );
    const open = await this.receipts.openProductDecisions(matching.filter((line) => !line.productId).map((line) => line.id), tx);
    const lines = matching.filter((line) => open.has(line.id) || history || (line.productId && line.id === id));
    const revision = createHash('sha256').update(JSON.stringify([
      id, anchor.updatedAt, scope, history, rules,
      lines.map((line) => [line.id, line.updatedAt, line.receipt.transaction?.id]),
    ])).digest('hex');
    return { anchor, merchantId, name, lines, open, ...ai, revision };
  }

  async preview(id: string, scope: MappingScope, history: boolean, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { anchor, lines, open, aiEnabled, suggestion, revision } = await this.context(id, scope, history, actorId, tx);
      return {
        revision, aiEnabled, suggestion,
        rawName: anchor.rawName, shop: anchor.receipt.merchant?.name ?? null,
        quantity: anchor.quantity.toString(), unit: anchor.normalizedUnit,
        productId: anchor.productId, variantId: anchor.productVariantId,
        lines: lines.map((line) => ({
          id: line.id, receiptId: line.receiptId, name: line.rawName,
          shop: line.receipt.merchant?.name ?? null,
          date: line.receipt.occurredOn?.toISOString().slice(0, 10) ?? null,
          booked: Boolean(line.receipt.transaction), open: open.has(line.id),
        })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async apply(id: string, dto: ClassifyReceiptItemDto, actorId: string) {
    const history = dto.history ?? false;
    if (Number(Boolean(dto.productId)) + Number(Boolean(dto.newProductName)) + Number(Boolean(dto.suggestionId)) !== 1 ||
      (dto.variantId && !dto.productId) || (dto.variantId && dto.newVariant) || (dto.suggestionId && dto.categoryId) ||
      (dto.suggestionId && dto.newVariant) || (dto.newProductName && !dto.categoryId) || (dto.suggestionId && history)) {
      throw new BadRequestException('PRODUCT_SELECTION_REQUIRED');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const { anchor, merchantId, name, lines, suggestion, revision } = await this.context(id, dto.scope, history, actorId, tx);
        if (revision !== dto.revision) throw new ConflictException('CLASSIFICATION_PREVIEW_CHANGED');
        for (const receiptId of [...new Set([anchor.receiptId, ...lines.map((line) => line.receiptId)])].sort()) {
          await this.receipts.lockReceipt(receiptId, tx);
        }
        let { productId, variantId, categoryId } = dto;
        let newProductName = dto.newProductName?.trim();
        let proposedVariant = dto.newVariant;
        if (dto.suggestionId) {
          if (!suggestion || suggestion.id !== dto.suggestionId || !lines.some((line) => line.id === id)) {
            throw new ConflictException('AI_SUGGESTION_CHANGED');
          }
          ({ productId, productVariantId: variantId, categoryId, variant: proposedVariant } = suggestion);
          if (!categoryId && (suggestion.categoryNameSk || suggestion.categoryNameEn || suggestion.categoryName)) {
            categoryId = await this.categories.findOrCreateFromAi({
              name: suggestion.categoryName,
              nameSk: suggestion.categoryNameSk,
              nameEn: suggestion.categoryNameEn,
              parentName: suggestion.parentCategoryName,
            }, actorId, tx) ?? undefined;
          }
          if (!productId) newProductName = suggestion.productName;
        }

        if (newProductName) {
          const found = (await tx.product.findMany({
            where: { isActive: true }, select: { id: true, name: true },
          })).filter((p) => normalizeName(p.name) === normalizeName(newProductName!));
          if (found.length) throw new ConflictException('CLASSIFICATION_PRODUCT_EXISTS');
          const product = await this.products.create({
            name: newProductName, categoryId, defaultUnit: dto.suggestionId ? suggestion?.defaultUnit : undefined,
          }, actorId, tx);
          productId = product.id;
        }
        if (!productId) throw new BadRequestException('PRODUCT_SELECTION_REQUIRED');
        const product = await tx.product.findFirst({ where: { id: productId, isActive: true } });
        if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
        if (categoryId && (!product.categoryId || (!dto.suggestionId && product.categoryId !== categoryId))) {
          await this.products.assignCategory(productId, categoryId, actorId, tx);
          await this.inbox.closeOpenItems(tx, { type: 'UNKNOWN_CATEGORY', entityId: productId }, actorId, 'RESOLVED');
        }
        if (proposedVariant) {
          const variant = await this.variants.findOrCreate({ ...proposedVariant, productId }, actorId, tx);
          variantId = variant.id;
        }

        await this.receipts.applyProductMapping(
          merchantId, name, productId, variantId ?? null, dto.suggestionId ? 'AI' : 'MANUAL', actorId, tx, lines,
        );
        return { updated: lines.length };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' || error.meta?.code === '40P01' || error.meta?.code === '40001')) {
        throw new ConflictException('CLASSIFICATION_PREVIEW_CHANGED');
      }
      throw error;
    }
  }
}
