# MONET receipt item workflows

These workflows start when eKasa returns a receipt. [Receipt capture and booking](receipt-workflows.md)

## Review the breakdown

Receipt details show the printed name, quantity, and amount of each line. **Adjustments** contains signed discounts. Unfamiliar line types keep their printed details. Comparable unit prices appear where MONET can derive them.

MONET books the receipt total when a paying account is set. If the printed lines add up to a different amount, choose **Review receipt total** to open its Inbox task.

- **Accept the receipt total** keeps the printed breakdown and allocates any remainder to **Uncategorized** in reports.
- **Correct line totals** keeps printed amounts available and shows the reviewed amounts separately. The displayed difference updates as you edit. Save when the reviewed sum equals the receipt total.
- Leave the task open to review it later.

For example, two 1 L cartons at €3.60 cost €1.80/L. A −€0.60 discount remains a separate line and the receipt total is €3.00.

## Link a product and remember the decision

Open the same classification panel from capture, Inbox, receipt details, or a batch’s product groups. Search by product, brand, or category. Select an existing product or create one and choose its category in the panel. Add a variant if known.

```mermaid
flowchart TD
    Line["Open a receipt line"] --> Product["Find or create the product and choose its category"]
    Product --> Scope{"Remember the match for which shops?"}
    Scope --> Shop["This shop"]
    Scope --> All["All shops"]
    Shop --> Preview["Review matching lines"]
    All --> Preview
    Preview --> Save["Confirm the mapping"]
    Product --> Skip["Skip to keep the Inbox task open"]
```

**This shop** is the default. **All shops** saves a fallback for the normalized receipt text. A shop-specific rule takes precedence. The preview identifies matching open lines, including booked receipts with a first product decision still open. It also shows when the selected line is being changed directly. To apply the rule to other settled lines, select **Preview reapplying to settled lines**, review the matches, and confirm **Apply to settled lines**.

AI suggestions appear with their confidence when ready, including while the panel is open. The search text and current selection stay in place. **Approve suggestion** saves an AI mapping. **Edit suggestion** opens the choice for a manual save, and **Reject suggestion** returns the line to manual review. You can classify immediately with AI pending or turned off. For a large batch, use the confidence preview to review the selected suggestions before approval.

Product decisions keep the booked total in place. The linked category determines how spending is reported. Find comparable prices in **Settings → Catalogue → Products → Price history**. The list includes purchases from accounts the viewer can read.


## Share catalogue rules

A catalogue pull can add a shop rule that takes precedence over a global fallback on later imports. Check the effective change in **Settings → Catalogue → Catalogue sync** before applying it. Within a scope, a local manual mapping stays in place. [Shared catalogue](../README.md#share-the-product-catalogue)
