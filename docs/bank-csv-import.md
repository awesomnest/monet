# Bank Statement CSV Import

MONET can import bank or credit-card statements as CSV files without storing raw personal CSV files on disk. Every import follows a two-step **Preview → Confirm** workflow so existing eKasa receipts and manual transactions are matched and skipped rather than double-counted.

## Supported formats

MONET includes built-in presets with automatic header detection plus a generic column mapper for any bank CSV:

1. **SLSP (George)** — Slovenská sporiteľňa George CSV exports (Slovak or English headers, `;` or `,` delimiter, UTF-8 / UTF-8 BOM / Windows-1250 encoding, `DD.MM.YYYY` dates, European decimal commas).
2. **Revolut** — Revolut account CSV statements (comma-separated, `Completed Date`, `Amount` + `Fee`, `State`, `Balance`). Rows in `PENDING`, `REVERTED`, or other non-completed states are automatically skipped.
3. **Custom CSV (Generic)** — Works with any bank export. Click **Adjust columns** after selecting a file to choose the delimiter (`,`, `;`, or Tab), date column, signed amount column (or separate Debit / Credit columns), description/counterparty columns, and optional running balance column.

---

## How to export your CSV

### Slovenská sporiteľňa (George)

1. Sign in to **George** in your browser (`george.slsp.sk`).
2. Open the checking or credit card account you want to import.
3. Set the desired date range in the transaction history filter.
4. Click **Export** (the download icon above the transaction list) and choose **CSV**.
5. In MONET, open **Accounts** (or **Transactions**), click **Import CSV**, select the matching account, leave **Bank format** on **Auto-detect** (or choose **SLSP (George)**), and upload the downloaded `.csv` file.

### Revolut

1. Open the **Revolut** app (or web app at `app.revolut.com`).
2. Select the currency account (for example, your EUR account).
3. Tap **More (`…`) → Statement** (or **Download statement** on the web).
4. Choose **Excel / CSV** format (select `.csv`) and pick your date range.
5. In MONET, open **Import CSV**, pick your Revolut account, leave **Bank format** on **Auto-detect** (or choose **Revolut**), and upload the `.csv` file.

### Other banks (Tatra banka, VÚB, ČSOB, Fio, mBank, etc.)

1. Export transaction history from your bank's web banking as **CSV** (`.csv`).
2. In MONET, open **Import CSV**, select the target account, choose **Auto-detect** or **Custom CSV**, and upload the file.
3. Click **Adjust columns** to map:
   - **Date column** (supports `YYYY-MM-DD`, `DD.MM.YYYY`, `DD/MM/YYYY`, and timestamps)
   - **Signed amount column** (negative = expense, positive = income) *or* separate **Debit (outflow)** and **Credit (inflow)** columns
   - Optional **Description**, **Counterparty**, **Currency**, and **Running balance** columns
4. Click **Apply column mapping** to refresh the preview.

---

## Receipt matching, balance impact, and closing balance

- **Auto-matching:** MONET compares every parsed row against existing non-deleted transactions on the same account using exact amount, direction, and a **±3 calendar day** window, prioritizing eKasa receipt bookings and text overlap.
- **No double-counting:** Matched rows are unchecked by default and marked **Matched to receipt** or **Matched to transaction**. Re-uploading an overlapping statement automatically skips lines you already imported.
- **Balance impact:** Choose whether newly imported lines affect the derived account balance or are saved as **Record only** (defaults to the account's setting).
- **Closing balance reconciliation:** When the CSV contains a running balance column dated on or after the account's opening date, MONET shows an optional checkbox to apply the statement's closing balance in the same atomic transaction — creating one audited balance adjustment (equivalent to **Set balance**) if a difference remains after posting the imported rows.
- **Privacy:** Uploaded CSV files are parsed strictly in server memory (up to 5 MB / 2,000 rows per import) and never written to disk.

---

## Auto-categorization rules

- **Deterministic offline matching:** Under **Settings → Auto-categorization rules**, you can define priority-ordered rules that match incoming CSV rows by **Counterparty**, **Description**, or **IBAN** using **Contains**, **Exact**, or safe **Regex** patterns (optionally scoped to one account or transaction type).
- **Preview suggestions:** Matching rules automatically pre-fill the category and optional clean description in the CSV preview and display a **Rule** badge.
- **Remember rule:** When you manually assign a category to an unmatched row in the CSV preview, check **Remember rule for future CSV imports** to save a reusable rule atomically alongside the imported transactions.

