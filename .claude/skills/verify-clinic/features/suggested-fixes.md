# Suggested fixes on the purchase-bill review

When the review of a purchase bill has a check that also carries a second value, the app shows it as one row in a single "Suggested fixes" panel at the top of the checklist. The pharmacist taps the value they want on each row, clicks one **Apply N fixes** button, then **Confirm reviewed values & add stock**. Apply changes the form and resolves the matching checks. It never saves, reviews or posts the invoice, and stock stays unchanged until Add stock.

## Sub-features

- `fix-product`: a typed or scanned product that closely matches a saved product shows "<typed> → <saved>". Spelling-only differences start picked. Differences in strength, pack or manufacturer start unpicked. Apply sends one `master-confirmations` call per product with `mismatchAcknowledged: true`.
- `fix-second-read`: a second OCR read that disagrees with the bill shows "Bill: <value>" and "Second read: <value>". It never starts picked. The second read replaces the field and clears that check.
- `fix-learned`: a learned correction (product or distributor name) shows "Learned: <name>" against "First read: <name>". Only a learned product or distributor name at the APPLY or TRUSTED tier starts picked. Picking the first read undoes the learning.
- `fix-supplier`: a saved supplier with the same GSTIN shows "Saved supplier: <name>" and starts picked only when the GSTINs are identical. When no saved supplier is close and the bill GSTIN is valid, a single "Save <name> as a new supplier" choice starts unpicked and needs supplier-save access.
- `fix-rounding`: printed net payable within 1 rupee of taxable plus GST plus TCS shows "Rounding <amount>" and starts picked.
- `fix-date`: goods received date before the invoice date offers the invoice date or today. It starts unpicked. When the invoice date is today, the single choice reads "Invoice date <date>".
- `fix-apply`: the button reads "Apply N fixes" for the picked rows and "Pick the fixes to apply" when none is picked. Products are confirmed first, then a new supplier is saved, then every field patch lands in one state update, with the notice "N fixes applied. Stock has not changed."
- `fix-no-repeat`: whatever a row offers is not repeated below the panel, and `fixCoverage` in `frontend/src/lib/purchase-suggested-fixes.ts` is the one list of what a row covers. A covered field has no "Needs checking" badge or learned chip, and its line has no "N check" chip. A product line with a row keeps its own card: candidate, what differs, Confirm Match, "Search saved products" and "Create new item". The matching section starts closed. Once one line is matched or created, lines printed with the same name, maker and pack are offered that product on their cards ("Same as line N"). The Supplier row hides "No saved supplier matches these details". The "Products need attention" box lists only blockers with no row. The stepper, the status cue and the Invoice checks nav share one count: "N fixes to apply" plus "N checks left". The nav hides at zero. Anything still open after Apply, or never covered, shows again.
- Not suggested, left as ordinary checks: missing pages, wrong document, row count, completeness, expired batch, invalid values with no second value, uncertain bill type, due date, duplicate invoice, historical hold, ambiguous or incomplete saved products, printed-versus-calculated line amounts.

## How to get to it (user POV)

- Inventory → **Purchases** → **Bill intake**. Scan or type a bill, or reopen an unfinished one. The panel is the first block of the checks list in the review form, whenever at least one suggestion exists.
- Direct route to a saved intake draft: `/dashboard/inventory?area=purchases&view=intake&intake=<id>`.

## Driving it with Playwright

Preconditions:

- `doctor.cjs` OK; logged in as `pharmacist`. Scan/OCR does not run in this stack, so the scripted bill is a saved intake draft that carries the flags a scan would add. CSV import drops per-line flags, so it cannot raise second-read or learned rows.

- **Run the whole proof.** `node .claude/skills/verify-clinic/scripts/drive-suggested-fixes.cjs [--instance NAME]`. It prints `PASS n/n checks · clicks <n> · evidence <dir>` and exits 0 only if every check passes.
- **What the bill holds.** `review-bill.cjs` creates four saved medicines, the saved supplier "Sri Sai Pharma Distributors" (GSTIN `36ABCDE1234F1Z1`) and one four-line bill. The bill has a differently spelled supplier name, a second-read batch on line 1 and a second-read MRP on line 2, a learned product on line 3, a printed net payable 0.40 above the calculated one, and a goods received date a day before the invoice date.
- **Find the panel.** `page.getByRole('region', { name: 'Suggested fixes' })`. Each row is a `fieldset` whose `legend` reads `<where> · <what>`, for example "Line 1 · Batch". Single choices are checkboxes labelled with the choice text. Two-choice rows are radios labelled `Source: text`. Clicking a checked input unpicks it.
- **Pick, apply, post.** Click the unpicked choices, then `getByRole('button', { name: /^Apply \d+ fixes?$/ })`, wait for the "fixes applied. Stock has not changed." notice, then `getByRole('button', { name: 'Confirm reviewed values & add stock' })` and wait for "Stock added" in `[aria-label="Stock status"]`.
- **Count clicks.** The driver records trusted clicks from review open to "Stock added". Three picks plus Apply plus Add stock is 5. It also records the time from the Apply click to the notice (about 0.2 s) and to Add stock becoming enabled (about 1 s, while the product check reruns).
- **Save a new supplier.** A second, one-line bill has a supplier name and GSTIN that are not saved. The panel shows one unpicked checkbox "Save <name> · <GSTIN> as a new supplier" and the button reads "Pick the fixes to apply". Picking it and clicking "Apply 1 fix" makes exactly one `POST /api/pharmacy/purchase-invoices/suppliers` and no draft, review or commit call. The `suppliers` table then holds the row, and the review shows "Matching saved supplier found".
- **Prove side effects.** After Apply, the network shows no `drafts`, `review` or `commit-stock` write and three `master-confirmations` calls. After Add stock it shows exactly one draft save, one review and one commit. The database shows the invoice `STOCK_COMMITTED` with the saved supplier name, rounding 0.4, the picked batch and MRP on the items, and one `PURCHASE` ledger row per line.
- **Phone.** At 390×844 the panel fits the screen, the page does not scroll sideways and Apply is fully visible and at least 36px tall. The panel photos are taken in a tall window (1800px desktop, 2600px phone) because the review has sticky top and bottom bars that would cover part of a normal-height shot.
- **Proof artifacts.** In `output/verify-clinic/evidence/<stamp>-suggested-fixes/`: `1-suggested-fixes-before.png`, `2-suggested-fixes-picked.png`, `3a-just-applied.png`, `3-after-apply.png`, `4-stock-added.png`, `5-new-supplier-saved.png`, `phone-suggested-fixes.png`, `result.json` and `summary.md`.
- **Video.** `node .claude/skills/verify-clinic/scripts/record-review-video.cjs [--instance NAME] --out <dir> --label <text>` records the same flow and prints its click count.

## Gotchas

- The stack copies the frontend sources when it launches. After changing the panel, stop and relaunch before driving.
- Picking a choice is not an invoice edit (the panel is marked `data-purchase-local-controls`), so it does not reset the catalogue check. Apply does reset it, so the checks count can briefly show "1 check left" while the catalogue rechecks. Wait for Add stock to enable before clicking it.
- Reads can look like writes. `POST /api/pharmacy/trade-terms/lookup` only reads agreed terms and is debounced by 400 ms, so it can land inside the Apply window. The driver ignores it in the new-supplier write check.
- Run the driver once per instance. A second run finds the first run's "Fresh Pharma …" supplier as a close saved supplier and shows a saved-supplier row instead of the new-supplier checkbox. Relaunch for a clean run.
- A second read longer than 120 characters, or one that is not a usable GSTIN, date or number, yields a plain check and no row.
- The panel's Edit link moves focus to the field. It does not apply anything.
- Use a fresh tag per run: the bill number and batches embed it, and a supplier GSTIN plus bill number pair posts only once per schema.
- The worktree needs `shared-types/dist` (build with `tsc -p shared-types/tsconfig.json`) and a complete `frontend/node_modules`. Without them the launch reports "Frontend readiness timed out" and every page answers 500; read `output/stack/verify-clinic-<name>/frontend.log`.
- The pinned **Invoice actions** bar has one main button that names the next step: `Apply n fixes`, `Go to suggested fixes`, `Next check · n left`, then the final label. It offers the fixes and each open check once, and it sets `aria-disabled` for 700 ms after it changes, which Playwright waits out. Look for the final label by name only once nothing is left to apply or visit, and prove a double click by clicking whatever now holds `[data-purchase-next-step]`.
