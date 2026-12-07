# MONET Product Roadmap

This roadmap tracks the planned household finance and price-intelligence milestones for **MONET** following `v0.4.1`. Every feature adheres to MONET's core principles: **self-hosted**, **offline-capable**, **fixed-precision decimal math (`NUMERIC` / `Decimal`)**, and **strict household access boundaries**.

---

## Planned Milestones

### `v0.5.0` — Automation & Savings Planning

| Feature | Issue | Summary |
| :--- | :---: | :--- |
| **Bank CSV & Transaction Auto-Categorization Rules** | [#22](https://github.com/awesomnest/monet/issues/22) | Deterministic offline `TransactionRule` matching (`COUNTERPARTY`, `DESCRIPTION`, `IBAN` with `CONTAINS`, `EXACT`, or safe `REGEX`) applied during bank CSV preview, with a one-click **"Remember rule"** checkbox on commit and a Settings management/tester panel. |
| **Scheduled Recurring Transactions & Bill Reminders** | [#23](https://github.com/awesomnest/monet/issues/23) | `RecurringRule` (weekly, monthly, quarterly, yearly) linked to `TransactionTemplate` or loan payment splits; processed daily via BullMQ in `APPROVE_IN_INBOX` or `AUTO_BOOK` mode; feeds exact schedules into Spending Predictions and triggers `BILL_DUE` Web Push / in-app alerts. |
| **Savings Goals / Sinking Funds (Virtual Envelopes)** | [#24](https://github.com/awesomnest/monet/issues/24) | Virtual `SavingsGoal` envelopes inside `SAVINGS`, `CASH`, and `BANK` accounts (e.g. Emergency Fund, Vacation, Annual Insurance) with progress %, required monthly saving, and earmarked vs. unallocated emergency runway separation in Analytics. |

### `v0.6.0` — Search, Export & Family Financial Literacy

| Feature | Issue | Summary |
| :--- | :---: | :--- |
| **Unified Household Search (`Cmd+K`) & Warranty Vault** | [#25](https://github.com/awesomnest/monet/issues/25) | Permission-scoped global quick search (`Cmd+K` / `Ctrl+K`) across transactions, receipts, line items, merchants, events, and tags, plus item-level `warrantyMonths` / `warrantyUntil` tracking linked to eKasa receipts in a dedicated Warranty Vault. |
| **Annual Financial Export Pack & Printable Reports** | [#26](https://github.com/awesomnest/monet/issues/26) | One-click annual ZIP archive of permission-scoped UTF-8 CSVs (ledger, receipts, line items, monthly Net Worth, loans & investments) plus clean `@media print` styling for Reports. |
| **Child Pocket Money & Financial Literacy Mode** | [#27](https://github.com/awesomnest/monet/issues/27) | Isolated, read-only pocket-money view for `CHILD` users linked to their own `CASH`/`SAVINGS` pocket-money account, with optional allowance `RecurringRule` schedules and personal `SavingsGoal` tracking — keeping household accounts completely hidden. |

---

## Recently Shipped (`v0.4.0` – `v0.4.1`)

- **Smart Price-Intelligent Shopping Lists & Supermarket Leaflets** — Shared household shopping lists, cheapest single-shop / 2-shop split optimizer, `CHILD` item-request mode, promotional leaflet offers ("letáky"), recurring event cloning, and missed-item prompts.
- **Privacy-First Web Push & In-App Notifications** — Auto-generated encrypted VAPID keys, lock-screen-safe Privacy mode, quiet hours, budget threshold / price alert / leaflet deal / backup failure / receipt attention triggers, and zero-permission "At the shop" sessions.
- **PWA Offline Receipt Capture & Realtime AI Progress** — Code-only IndexedDB offline outbox, on-device photo QR decoding, Web Share Target, WebSocket live AI check progress, multi-level bilingual category hierarchy, and optional read-only DALI food service.

---

## Contributing

Have a suggestion or want to help build one of the items above? Comment on the linked GitHub issue and review [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
