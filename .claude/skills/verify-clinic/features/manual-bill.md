# Manual purchase bill

A pharmacist types a distributor's bill into the verification table: the supplier and bill number in the header row, and one row per product line with batch, expiry, paid and free quantity, rate and GST. They resolve any product the catalogue doesn't know, press **Verify** on every row to say it matches the paper, then choose "Confirm reviewed values & add stock". The bill becomes `STOCK_COMMITTED` and the received units (paid + free) are added to stock for each line's batch.

## Sub-features

- `bill-new-product`: a line whose product isn't in the catalogue reads "Not in inventory" in its product cell and cannot be verified until it is created. A skin-care HSN (3303 to 3307) offers one press, "Create as cosmetic / skin care", and any line offers "Create new item", where the reviewer chooses the kind and presses "Create new item" again.
- `bill-known-product`: a line that exactly matches a saved product and pack reads "In inventory · <name>" and needs no product step; a new batch adds stock to that product.
- `bill-multi-line`: "+ Add line" adds a row; each line posts its own `PURCHASE` ledger row.
- `bill-verify`: every row of a typed bill starts red ("Needs verification") and turns green only when the reviewer presses its **Verify**. Verify is disabled while the row has an open check: a missing required value, an unsaved supplier, a product that is not in inventory. Editing a verified row turns it red again and shows the verified value struck through; typing the verified value back turns it green again.
- `bill-bar`: the pinned bar's main button names the next step: "Next to verify · N left" while a row is red, "Check totals" while the totals disagree with printed amounts, then the final action. A typed bill has no printed totals until the reviewer types the bill's net payable into the totals row, which reads "No printed totals to compare" and keeps the bar on "Check totals" until then. The driver types it from the bill as part of filling it.
- `bill-post-once`: the final action saves, reviews and commits exactly once, even when double-clicked.
- `bill-duplicate`: re-posting the same GSTIN and bill number is refused in the sticky action bar with a red "Nothing added" status, "Already on <bill> · <status>" and "Open existing invoice". The posting and Save draft buttons are withdrawn until the user edits the bill. Stock is unchanged, and opening the existing invoice scrolls its comparison into view.
- `bill-phone`: the whole flow works at 390px, with no horizontal scroll and the final action fully on screen.
- `bill-readback`: posted bills appear under Purchase bills and their products under Stock list.
- `bill-save-draft`: "Save draft" saves the bill without changing stock. The verified rows stay green after the save and after a reload of the same tab (the browser keeps them in `sessionStorage`); reopened from Recent invoices or in a new browser they come back red. Not scripted.

## How to get to it (user POV)

- Sidebar **Inventory** → **Purchases** tab → **Bill intake** (method tab **Scan or enter**) → link **Type instead**.
- Purchases → **Purchase bills** register → **New** bill action (opens the same form with `new=<key>`).
- Inventory → **Today** → "Scan or enter bill" button.
- Direct route: `/dashboard/inventory?area=purchases&view=intake`, then **Type instead**.

## Driving it with Playwright

Preconditions:

- `doctor.cjs` reports `DOCTOR OK`; logged in as `pharmacist`.
- The bill number is unused for GSTIN `27AABCS1234F1ZR` in this schema (the driver tags it per run).

- **Run the whole proof.** Run `node .claude/skills/verify-clinic/scripts/drive-manual-bill.cjs`. It prints a PASS or FAIL line per check, then `PASS n/n checks · evidence <dir>`, and exits 0 only if all checks pass. Use `--only new,duplicate` to rerun a subset; `duplicate` needs `new` in the same run.
- **Open the form.** Go to the intake route and click `getByRole('link', { name: 'Type instead' })`. The table appears with a header row, one empty line row and a totals row; the bar reads "Next to verify · 2 left".
- **Enter the header.** In `getByRole('group', { name: 'Bill header' })` fill `Distributor`, `GSTIN` and `Invoice No.` (`#distributor-name`, `#distributor-gstin`, `#invoice-number`). The supplier must be saved before the header can be verified: click `Save as new supplier` when the Distributor cell offers it, and skip it when the cell already reads "✓ saved supplier". DL No. (`#distributor-dl`) is required before review and sits in the header's detail: click `Bill header details` on desktop. On a phone that button is hidden, so click the bar's main button, which opens the detail that holds the first red cell.
- **Enter a line.** Scope to `getByRole('group', { name: /^Line N ·/ })`. Click `Line N details`, choose the stock unit from `Stock unit` (`selectOption({ label: 'Tube' })`; it is a list, not a text box), and fill `Pack Size`, `HSN` and `MRP` there. Fill `Product`, `Batch`, `Expiry` (as `08/2028`), `Paid Qty`, `Free Qty` and `Rate` in the row. `GST %` already reads `6+6`. Use `getByLabel(label, { exact: true })` inside the row, because "Rate" and "Reported …" names overlap.
- **Resolve products.** After typing, the app POSTs `/master-matches` and each unknown product's cell reads "Not in inventory". A skin-care HSN shows `Create as cosmetic / skin care` (one `master-confirmations` call). Otherwise click `Create new item`, choose the kind in `select#product-<i>-new-kind` (`Medicine`, `Cosmetic / skin care` or `Other consumable`), then click the `Create new item` button inside the line's detail. Wait until no cell reads "Checking inventory…".
- **Verify.** Click `Verify header` and `Verify line N` for every row. `scripts/review-table.cjs` `verifyRows(page)` presses each enabled Verify in turn. Every row reads `data-status="verified"` and the bar's main button becomes `[data-purchase-next-step="final"]`.
- **Post.** Click `getByRole('button', { name: 'Confirm reviewed values & add stock' })`. Within about 1s, `[aria-label="Stock status"]` reads "Stock added" with `Reference: PINV-<bill>-<suffix>`, the table locks, and "Back to list" and "New invoice" appear.
- **Prove side effects.** `L.sql(state, ...)`: `pharmacy_purchase_invoices.status = 'STOCK_COMMITTED'`; `inventory_items.currentStock` per product name rose by paid + free; `stock_transactions` has one `PURCHASE` row per line with `reference LIKE 'PINV-<bill>-%'`.
- **Duplicate.** After a refused post, read the outcome from `getByRole('region', { name: 'Invoice actions' }).getByRole('alert')`. It contains one `[data-review-state="error"]` pill, and the bar has no `Confirm reviewed values & add stock` or `Save draft` button. `Open existing invoice` in the bar opens `[aria-label="Compare with saved invoice"]`.
- **Proof artifacts.** In `output/verify-clinic/evidence/<stamp>-manual-bill/`: `summary.md`, `result.json`, `<run>-1-intake-home.png`, `-2-filled.png`, `-3-verified.png`, `-4-stock-added.png`, `duplicate-refused-as-seen.png`, `duplicate-open-existing.png` and `readback-*.png`.

## Gotchas

- The workbench smooth-scrolls its feedback block into view after most outcomes. Measure anything above the action bar only after its position stops changing. A reading taken at the moment text appears can be about 2,500px off and is wrong (this skill once reported a false "off-screen refusal" that way). The sticky action bar needs no wait.
- Product matching is asynchronous and re-renders the table. Hold element ids, not live locators, across a confirmation, or `getAttribute` waits 60s on a node that is gone.
- The final action holds `aria-disabled` for 700 ms after it appears, and is disabled while the product check reruns. Wait for it to be enabled before clicking.
- Once a product exists, its detail also renders a "Check or correct saved product details" form with its own `Product kind` select. `getByLabel('Product kind')` then matches two elements, so use the `-new-kind` id.
- A product created with "Create new item" persists even if the bill is never posted. A rerun with the same name takes the known-product path, so use per-run names.
- The round **"N"** badge at the bottom-left (over "Save draft" on a phone) is the Next.js dev-mode indicator, not app UI. Ignore it in UX review.
- `page.screenshot({ fullPage: true })` captures only the viewport: the workspace scrolls inside its own container. Scroll the target into view and take several shots instead.
- After posting, the URL keeps `#distributor-name` and gains no `invoice=` id. To reopen a posted bill, go through Purchase bills (`Open bill <no>`), not the current URL.
- A saved invoice opened by a user with review permission and no create permission shows read-only cells, still offers **Verify**, and ends in "Mark Reviewed". That user cannot add stock.
