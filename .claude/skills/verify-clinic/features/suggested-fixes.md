# Suggested fixes in the purchase-bill verification table

The review of a purchase bill is one table: a header row, one row per line, and a computed totals row. When a check also carries a second value, the app offers it as a button that starts with an arrow ("→ value") inside the cell it changes. One click applies that one fix. Nothing is picked on load, nothing applies on load, there is no Apply button, and no fix saves, reviews or posts the invoice or changes stock. A fix that would change several lines is one radiogroup above the table instead. A fix never verifies a row: an edited cell shows the value the scan read struck through, its row is red, and the reviewer presses that row's **Verify**.

## Sub-features

- `fix-product`: a typed or scanned product that closely matches a saved product shows `→ <typed> → <saved> · <pack> · <maker>` in its product cell, beside "Possible match", **Confirm Match** and **Create new item**. A click sends one `master-confirmations` call and the cell then reads the saved name.
- `fix-second-read`: a second OCR read that disagrees with the bill shows `→ <value>` in that cell (Batch in the row, MRP in the line's detail). The click writes the second read into the cell.
- `fix-learned`: a learned correction shows the value the scan read struck through, a "learned" note and **undo** in the cell. Undo puts the first read back.
- `fix-supplier`: a saved supplier with the same GSTIN shows `→ <saved name> · <GSTIN>` in the Distributor and GSTIN cells (one fix, shown in both). A valid GSTIN with no saved supplier shows **Save as new supplier** in the Distributor cell, and a GSTIN that fails its check digit but has one repair shows `→ <GSTIN> + save supplier` in the GSTIN cell. The row's **Verify** stays blocked until the supplier is saved, and the cell then reads "✓ saved supplier".
- `fix-rounding`: a printed net payable within 1 rupee of taxable plus GST plus TCS shows `→ Rounding <amount>` in the totals row.
- `fix-date`: a goods received date before the invoice date shows `→ Invoice date <date>` in the header's Goods Received cell.
- `fix-line-total`: a printed line total that is the quantity times the rate before discount and GST shows `→ <calculated> (not printed)` in the line total cell. The click blanks the printed amount, so the calculated one stands.
- `fix-bill-wide`: a bill that prints one combined GST amount and reads 0% on every line shows one radiogroup, named for the lines and the field (`Lines 1–3 · GST rate`), with two radios: "Same state: CGST 9% + SGST 9%" and "Other state: IGST 18%". Neither is picked on load. A pick writes the rate on every covered line and offers **undo**; each line still needs its own Verify.
- Not suggested, left as ordinary open checks in the row: missing pages, wrong document, row count, expired batch, invalid values with no second value, uncertain bill type, due date, duplicate invoice, historical hold, ambiguous or incomplete saved products.

## How to get to it (user POV)

- Inventory → **Purchases** → **Bill intake**. Scan or type a bill, or reopen an unfinished one. Each fix is in its cell, and a bill-wide fix is above the table.
- Direct route to a saved intake draft: `/dashboard/inventory?area=purchases&view=intake&intake=<id>`.

## Driving it with Playwright

Preconditions:

- `doctor.cjs` OK; logged in as `pharmacist`. Scan/OCR does not run in this stack, so the scripted bills are saved intake drafts that carry the flags, learned corrections and printed amounts a scan would add (`review-bill.cjs`). CSV import drops per-line flags, so it cannot raise second-read or learned fixes.

- **Run the whole proof.** `node .claude/skills/verify-clinic/scripts/drive-suggested-fixes.cjs [--instance NAME]`. It prints `PASS n/n checks · clicks <n> · evidence <dir>` and exits 0 only if every check passes.
- **What the bills hold.** `review-bill.cjs` creates four saved medicines, the saved supplier "Sri Sai Pharma Distributors" (GSTIN `36ABCDE1234F1Z1`) and four bills. The four-line bill has a differently spelled supplier name, a second-read batch on line 1 and a second-read MRP on line 2, a learned product on line 3, a printed net payable 0.40 above the calculated one, and a goods received date a day before the invoice date. The three-line bill reads 0% GST on every line and prints a GST total of 18% of its taxable total. The one-line bill has an unsaved supplier with a valid GSTIN. The long bill has long names, long batches and amounts of eight digits.
- **Find a fix.** `row.getByRole('button', { name: /^→ / })`, where `row` is `page.getByRole('group', { name: /^Line 1 ·/ })`, `'Bill header'` or `'Totals'`. Open `Line N details` first for a detail cell such as MRP. Find the bill-wide choice with `page.getByRole('radiogroup', { name: /GST rate$/ })` and its `radio`s.
- **Click a fix at its left end.** A long label can run under the next cell, so a click at the button's centre can land on another control. The driver clicks with `position: { x: 8, y: 8 }`.
- **Nothing on load.** The driver reads every cell the fixes would change before touching anything, checks that each still holds the value the draft carried, that every row is `data-status="open"`, and that no write other than the product check (`POST …/master-matches`) and the agreed-terms lookup (`POST …/trade-terms/lookup`) reached the server.
- **Apply, verify, post.** Click each fix, wait for the saved product to show in its cell before the next, press every **Verify**, then the final action. Eight fix clicks, one detail toggle, five Verify clicks and one final click is 15 clicks from open to "Stock added".
- **Prove side effects.** The fixes alone sent no `drafts`, `review` or `commit-stock` write, and three `master-confirmations` calls (one per saved product). The final action sent exactly one draft save, one review and one commit. The database shows the invoice `STOCK_COMMITTED` with the saved supplier name, rounding 0.4, the picked batch and MRP on the items, and one `PURCHASE` ledger row per line.
- **Save a new supplier.** The one-line bill has a supplier name and GSTIN that are not saved. Clicking **Save as new supplier** makes exactly one `POST /api/pharmacy/purchase-invoices/suppliers` and no draft, review or commit call. The `suppliers` table then holds the row and the cell reads "✓ saved supplier".
- **Bill-wide choice.** Both radios start unchecked. Checking the first sets "9+9" in every line's GST % cell, checking the second sets "IGST 18", **undo** restores "0+0", every row stays red throughout, and no write reaches the server.
- **Phone.** At 390×844 the page must not scroll sideways, the table must fit its box, each fix must sit inside the table so its whole label can be read, and the bill-wide choice must fit the screen.
- **Proof artifacts.** In `output/verify-clinic/evidence/<stamp>-suggested-fixes/`: `1-fixes-offered.png`, `2-fixes-applied.png`, `3-verified.png`, `4-stock-added.png`, `5-new-supplier-saved.png`, `6-bill-wide-before.png`, `6-bill-wide-picked.png`, `phone-inline-fixes.png`, `phone-bill-wide-fix.png`, `result.json` and `summary.md`.
- **Video.** `node .claude/skills/verify-clinic/scripts/record-review-video.cjs [--instance NAME] --out <dir> --label <text>` records the same flow and prints its click count.

## Gotchas

- The stack copies the frontend sources when it launches. After changing the table, stop and relaunch before driving.
- A fix is not an invoice edit that resets the catalogue check, but a changed product cell does re-run it. Wait for the next fix or Verify to be enabled instead of clicking at once. The final action also holds `aria-disabled` for 700 ms after it appears.
- Reads can look like writes. `POST …/trade-terms/lookup` and `POST …/master-matches` only read, and the first is debounced by 400 ms, so a write check must ignore both.
- Content inside a closed `<details>` has no layout in Chrome: `innerText` is empty and `fill` waits forever. Open the row's detail with its own button first.
- A second read longer than 120 characters, or one that is not a usable GSTIN, date or number, yields a plain open check and no fix.
- Use a fresh tag per run: the bill number and batches embed it, and a supplier GSTIN plus bill number pair posts only once per schema.
- The worktree needs `shared-types/dist` (build with `tsc -p shared-types/tsconfig.json`) and a complete `frontend/node_modules`. Without them the launch reports "Frontend readiness timed out" and every page answers 500; read `output/stack/verify-clinic-<name>/frontend.log`.
- The pinned **Invoice actions** bar has one main button that names the next step: `Next to verify · n left`, `Check totals`, then the final label. It holds `aria-disabled` for 700 ms after it changes, which Playwright waits out. Look for the final label by name only once every row is verified and the totals agree, and prove a double click by clicking whatever now holds `[data-purchase-next-step]`.
