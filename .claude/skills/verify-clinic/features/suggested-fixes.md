# The review table on the purchase-bill review

Every check that needs the reviewer is one row in a single table, "Check before adding stock", directly under the stepper. A row shows what the bill says, a crop of where the scan read it, the change on offer and one action. The pharmacist clicks the change they want on each row, or clicks **Accept N suggested** once for every row that has a suggestion, then **Confirm reviewed values & add stock**. A click changes the form and settles the row. It never saves, reviews or posts the invoice, and stock stays unchanged until Confirm.

## Sub-features

- `row-product`: a typed or scanned product that closely matches a saved product shows "<typed> → <saved>" with **Use saved product**. Spelling-only differences are suggested. Differences in strength, pack or manufacturer are not. Accepting sends one `master-confirmations` call per product with `mismatchAcknowledged: true`.
- `row-second-read`: a second OCR read that disagrees with the bill shows two chips, "Keep <value>" and "Read again as <value>". Neither is ever suggested. The second read replaces the field and settles the row.
- `row-learned`: a learned correction (product or distributor name) shows "Learned: <name>" against "First read: <name>". Only a learned product or distributor name at the APPLY or TRUSTED tier is suggested. Choosing the first read undoes the learning.
- `row-supplier`: a saved supplier with the same GSTIN shows **Use saved supplier** and is suggested only when the GSTINs are identical. When no saved supplier is close and the bill GSTIN is valid, a "Save <name> · <GSTIN> as a new supplier" row appears. It is optional, so it does not count as left to fix, and it needs supplier-save access.
- `row-rounding`: a printed net payable within 1 rupee of taxable plus GST plus TCS shows "Rounding <amount>" and is suggested.
- `row-date`: a goods received date before the invoice date offers the invoice date or today. It is not suggested.
- `row-input`: a missing header field such as the drug licence number is a row with an input. Settling the row before it moves focus into the input. Enter saves it and Escape puts the old value back.
- `row-total`: a printed net payable more than 1 rupee from the calculated one is a **Bill total** row.
- `row-gst-rate`: when every line reads 0% GST, the bill prints no CGST/SGST/IGST split and the printed GST total equals one standard slab of the taxable amount, a **GST rate** row (key `lines:gst-rate`) offers two chips, "Same state: CGST x% + SGST x%" and "Other state: IGST x%". It picks "Same state" when the supplier GSTIN and the clinic GSTIN (Settings, clinic details) share their first two characters, and "Other state" when they differ, but only when both GSTINs pass the check digit. With either missing or failing, neither is picked. A picked chip is only selected, nothing is written until **Accept N suggested** or a chip click, and the other chip can still be chosen. Choosing one sets the rates on every line and leaves the GST amounts the bill does not print blank. It also settles the generic Bill total row.
- `row-line-total`: a line total that matches the product value, not the product value plus GST, shows a **Line total** row (key `<line>:lineTotal`) with the bill value and a chip "not printed, <calculated>". Choosing the chip marks the line total as not printed. Keeping the bill value leaves the check open.
- `row-products`: the **New products** row groups lines that name the same product. One kind chip and **Create N products** create them in order, with one catalogue recheck at the end.
- `row-focus`: settling a row moves focus to the next open row's first control, then to Confirm once nothing is left. The count is announced as "Done. N left to fix."
- `row-typed`: a bill typed by hand opens **All bill details** and lists one row per line with empty fields, each with a **Go to line N** button.
- Not rows: missing pages, wrong document, row count and completeness stay in the notice above the table. Expired batch, invalid values with no second value, due date, duplicate invoice and historical hold stay as ordinary checks inside **All bill details** or the action bar.

## How to get to it (user POV)

- Inventory → **Purchases** → **Bill intake**. Scan or type a bill, or reopen an unfinished one. The table sits under the stepper whenever the draft is being edited. **All bill details** below it is closed for a scan and open for a typed or CSV bill.
- Direct route to a saved intake draft: `/dashboard/inventory?area=purchases&view=intake&intake=<id>`.

## Driving it with Playwright

Preconditions:

- `doctor.cjs` OK; logged in as `pharmacist`. Scan/OCR does not run in this stack, so the scripted bill is a saved intake draft that carries the flags a scan would add. CSV import drops per-line flags, so it cannot raise second-read or learned rows.

- **Run the whole proof.** `node .claude/skills/verify-clinic/scripts/drive-suggested-fixes.cjs [--instance NAME]`. It prints `PASS n/n checks · clicks <n> · evidence <dir>` and exits 0 only if every check passes.
- **What the bill holds.** `review-bill.cjs` creates four saved medicines, the saved supplier "Sri Sai Pharma Distributors" (GSTIN `36ABCDE1234F1Z1`) and one four-line bill. The bill has a differently spelled supplier name, a second-read batch on line 1 and a second-read MRP on line 2, a learned product on line 3, a printed net payable 0.40 above the calculated one, and a goods received date a day before the invoice date.
- **Find the table.** `page.getByRole('region', { name: 'Check before adding stock' })`. Each row is `li[data-row-key]` inside `ol[aria-label="Things to check"]`. Keys read `header:supplier`, `header:rounding`, `header:goodsReceivedDate`, `header:new-supplier`, `seed-<tag>-1:batchNumber`, `seed-<tag>-3:productName:learned`, `seed-<tag>-1:product` and `new-products`. A suggested chip has `data-suggested="true"`.
- **Click, accept, post.** Click the unsuggested chips (`Read again as …`, the date row's **Accept**), then `getByRole('button', { name: /^Accept \d+ suggested$/ })`, wait for the `Done (N)` summary, then `getByRole('button', { name: 'Confirm reviewed values & add stock' })` and wait for "Stock added" in `[aria-label="Stock status"]`. Confirm stays disabled while the product check reruns.
- **Count clicks.** The driver records trusted clicks from review open to "Stock added". Three row clicks plus Accept plus Confirm is 5, the same as the old three picks plus Apply plus Add stock. It also records the time from the first row click to `Done (9)` and to Confirm becoming enabled.
- **Save a new supplier.** A second, one-line bill has a supplier name and GSTIN that are not saved. The table shows a `header:new-supplier` row with **Save supplier** and still reads "0 left to fix". Clicking it makes exactly one `POST /api/pharmacy/purchase-invoices/suppliers` (plus a read-only `master-matches` recheck) and no draft, review or commit call. The `suppliers` table then holds the row, and the review shows "Matching saved supplier found".
- **Prove side effects.** After Accept, the network shows no `drafts`, `review` or `commit-stock` write and three `master-confirmations` calls. After Confirm it shows exactly one draft save, one review and one commit. The database shows the invoice `STOCK_COMMITTED` with the saved supplier name, rounding 0.4, the picked batch and MRP on the items, and one `PURCHASE` ledger row per line.
- **Phone.** At 390×844 the table fits the screen, the page does not scroll sideways, **Accept N suggested** is fully visible and every row button is at least 40px tall. Row photos are taken in a tall window (1800px desktop, 2600px phone) because the review has sticky top and bottom bars that would cover part of a normal-height shot.
- **Proof artifacts.** In `output/verify-clinic/evidence/<stamp>-review-table/`: `1-review-table-before.png`, `2-review-table-after-three-clicks.png`, `3a-just-accepted.png`, `3-after-accept.png`, `4-stock-added.png`, `5-new-supplier-saved.png`, `phone-review-table.png`, `result.json` and `summary.md`.
- **Video.** `node .claude/skills/verify-clinic/scripts/record-review-video.cjs [--instance NAME] --out <dir> --label <text>` records the same flow and prints its click count.

## Gotchas

- The stack copies the frontend sources when it launches. After changing the table, stop and relaunch before driving.
- Choosing a chip is not an invoice edit (the table is marked `data-purchase-local-controls`), so it does not reset the catalogue check. Accept does reset it, so the table can briefly show a "Checking products…" row and "1 left to fix" while the catalogue rechecks. Wait for Confirm to enable before clicking it.
- Reads can look like writes. `POST /api/pharmacy/trade-terms/lookup` only reads agreed terms and is debounced by 400 ms, and `POST /api/pharmacy/purchase-invoices/master-matches` only reads matches. The driver ignores both in the new-supplier write check.
- Run the driver once per instance, or delete the `suppliers` rows named "Fresh Pharma …" first. A second run finds the first run's supplier as a close saved supplier and shows a saved-supplier row instead of the new-supplier row.
- A second read longer than 120 characters, or one that is not a usable GSTIN, date or number, yields a plain check and no row.
- A row's **Edit** or **Go to** button moves focus to the field in **All bill details**, opening the section if it is closed. It does not change anything.
- Use a fresh tag per run: the bill number and batches embed it, and a supplier GSTIN plus bill number pair posts only once per schema.
- The worktree needs `shared-types/dist` (build with `tsc -p shared-types/tsconfig.json`) and a complete `frontend/node_modules`. Without them the launch reports "Frontend readiness timed out" and every page answers 500; read `output/stack/verify-clinic-<name>/frontend.log`.
- The pinned **Invoice actions** bar has one main button that names the next step: `Apply n fixes` while checks are open and some have a suggested change, `Next check · n left` while checks are open and none do, then the final label once nothing is left. `Apply n fixes` presses the table's own **Accept N suggested**, and `Next check` moves focus to the first open row, so the table's focus flow is the only navigation. The bar sets `aria-disabled` for 700 ms after the main button changes, which Playwright waits out. Look for the final label by name only once nothing is left, and prove a double click by clicking whatever now holds `[data-purchase-next-step]`.
