import type { Prisma } from '../generated/prisma/client.js';

/**
 * Reconciles booked/classified receipt items with active shopping lists:
 * 1. Marks matching PENDING/CHECKED shopping list items as PURCHASED.
 * 2. If the matched shopping list is linked to an active Event and the receipt
 *    item has no Event yet, automatically assigns receiptItem.eventId = list.eventId.
 *
 * Matching precedence:
 *   1) Explicit receipt.shoppingListId (if ACTIVE)
 *   2) CHECKED items on any ACTIVE shopping list
 *   3) PENDING items on ACTIVE Event-linked shopping lists
 */
export async function reconcileReceiptWithShoppingLists(
  tx: Prisma.TransactionClient,
  receiptId: string,
): Promise<{ matchedCount: number; eventAssignedCount: number }> {
  const receipt = await tx.receipt.findUnique({
    where: { id: receiptId },
    select: {
      id: true,
      shoppingListId: true,
      items: {
        where: { kind: 'ITEM', productId: { not: null } },
        select: { id: true, productId: true, eventId: true },
        orderBy: { position: 'asc' },
      },
    },
  });
  if (!receipt || !receipt.items.length) {
    return { matchedCount: 0, eventAssignedCount: 0 };
  }

  const productIds = [...new Set(receipt.items.map((i) => i.productId!).filter(Boolean))];
  if (!productIds.length) return { matchedCount: 0, eventAssignedCount: 0 };

  const openListItems = await tx.shoppingListItem.findMany({
    where: {
      productId: { in: productIds },
      status: { in: ['PENDING', 'CHECKED'] },
      list: { status: 'ACTIVE' },
      OR: [
        ...(receipt.shoppingListId ? [{ listId: receipt.shoppingListId }] : []),
        { status: 'CHECKED' },
        { list: { eventId: { not: null } } },
      ],
    },
    include: {
      list: {
        select: {
          id: true,
          eventId: true,
          event: { select: { id: true, deletedAt: true } },
        },
      },
    },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });

  if (!openListItems.length) return { matchedCount: 0, eventAssignedCount: 0 };

  const priorityOf = (item: (typeof openListItems)[number]): number => {
    if (receipt.shoppingListId && item.listId === receipt.shoppingListId) return 0;
    if (item.status === 'CHECKED') return 1;
    return 2;
  };
  openListItems.sort((a, b) => priorityOf(a) - priorityOf(b) || a.position - b.position);

  const usedListItemIds = new Set<string>();
  let matchedCount = 0;
  let eventAssignedCount = 0;

  for (const rItem of receipt.items) {
    const match = openListItems.find(
      (li) => !usedListItemIds.has(li.id) && li.productId === rItem.productId,
    );
    if (!match) continue;
    usedListItemIds.add(match.id);

    await tx.shoppingListItem.update({
      where: { id: match.id },
      data: { status: 'PURCHASED', purchasedReceiptItemId: rItem.id },
    });
    matchedCount += 1;

    const activeEventId =
      match.list.event && match.list.event.deletedAt === null ? match.list.event.id : null;
    if (activeEventId && !rItem.eventId) {
      await tx.receiptItem.update({
        where: { id: rItem.id },
        data: { eventId: activeEventId },
      });
      eventAssignedCount += 1;
    }
  }

  return { matchedCount, eventAssignedCount };
}
