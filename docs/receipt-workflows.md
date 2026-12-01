# MONET receipt workflows

Use these workflows to capture, book, recover, and review receipts. [Item breakdown and product linking](receipt-item-workflows.md)

## Capture and book a receipt

1. On a daily screen, choose **+ → Add receipt**. The **Import receipts** action on Receipts opens the same capture screen. The installed app’s **Upload receipt** shortcut opens the capture menu, and **Scan receipt** opens the camera.
2. Scan the QR code live (with optional flashlight when supported), **Take photo** using the phone’s native camera, choose photos from the gallery, or enter the printed code. Camera access requires HTTPS. Photos are decoded on the device so only the 34-character eKasa code is kept — never the photo bytes. If a QR code cannot be read from a photo, MONET immediately alerts you to take the photo again or enter the printed code.
3. **Offline capture:** If your phone is offline or Tailscale is disconnected, the installed PWA opens Offline Capture Mode on `/upload` using your last-saved account, card, and person labels on that device. Scanned and decoded codes are stored in the device’s IndexedDB outbox and sync automatically (with `Idempotency-Key` deduplication) once MONET is reachable again.
4. For an adult, capture starts with the last eligible account and optional beneficiary used on the device. A writable EUR account books one expense at the receipt total. **Assign in Inbox** saves the receipt and opens an account task.
5. Read the result card for the shop, date, total, and booking status. Recognized lines are summarized. Open an unfamiliar line to classify it, or skip it to leave the decision in Inbox.

Children can upload and select an optional beneficiary. Their result shows upload status, and an adult chooses a paying account and reviews the lines in Inbox.

```mermaid
flowchart TD
    Capture["Scan, choose a photo, or enter the printed code"] --> Lookup["Look up the receipt in eKasa"]
    Lookup --> Result["Show the result"]
    Result --> Child["Child sees upload status"]
    Result --> Account{"Adult chose a writable account?"}
    Account -->|Yes| Book["Book the receipt total"]
    Account -->|No| Inbox["Open an account task"]
    Book --> Review["Review open product decisions and totals"]
    Inbox --> Assign["Assign payment in capture or Inbox"]
    Assign --> Review
```

**Correct payment** updates the receipt and its existing expense together. Both accounts must be writable by the viewer. If someone already changed the receipt, reload its latest payment details and confirm again. A receipt beneficiary change updates inherited line assignments. Explicit line beneficiary choices stay attached to their lines.

**Change the balance** starts from the account default. **No, record only** includes the expense in reports and history. A posting selected to change the balance counts when its date is on or after the account’s opening date. Use **Settings → Household → Accounts → Set balance** to compare the ledger at the end of a chosen date with the bank and post one audited adjustment.

## Recover an import

| Outcome | Next action |
| --- | --- |
| Duplicate | Choose **Review duplicate**. Inbox can keep the original or, after review, book a separate receipt when the original is available to you. |
| Unreadable photo | Open the unreadable item in Inbox. Use the filename to find the original photo and enter the code printed above the QR. |
| eKasa delayed | A working result shows that the lookup is in progress. Historical jobs show pause reasons and resume times. |
| eKasa failed | Choose **Retry eKasa lookup** with the code MONET saved. If the purchase has no usable code, **Add transaction** records an expense. |
| Couldn’t send | Retry the photo or code from the capture screen while it is still open. |
| Total mismatch | Choose **Review receipt total**. Compare printed and reviewed amounts and resolve or defer the task. [Receipt item workflows](receipt-item-workflows.md) |

## Submit a historical batch

1. Open **Receipts → Batch import** and choose the photos or a folder. The browser reads one photo at a time with the QR decoder. Preview new codes, already imported codes, repeats in the selection, and unreadable photos.
2. Choose any unreadable photos to retry on the server. Both readers release the bytes after decoding. The saved result contains the code or the filename and a final unreadable status.
3. Use one writable EUR account, or leave it unset for later assignment. Choose **Change the balance** or **No, record only**. The choice follows each receipt into Inbox.
4. Submit the selection. If interrupted, reopen the batch marked **Upload incomplete** and resume. MONET keeps the ordered code list in the browser and resumes at the positions the server still needs. Reselect any photo still needed for a chosen server retry.
5. **Safe to close** appears once the server has stored every position and accepted the final submission. eKasa processing and pauses continue in the background. Reopen the job from Dashboard or batch history.

The report shows results as they arrive, dates before or from the opening date, unavailable dates, and receipts awaiting account assignment. It links to individual outcomes and ranks open product groups by line count and amount. Each group shows its share of the open lines. Review one group to classify matching open purchases together. The completed report also offers a batch-wide balance impact change.
