# Purchase invoice OCR

Invoice extraction runs a real Codex model through ChatGPT OAuth, using the same
environment as the embedded pharmacy agent. It does not use `OPENAI_API_KEY`,
`OPENAI_VISION_MODEL`, canned invoice results, or an API-key fallback.

The backend host must have Codex 0.153.4 or newer installed and logged in using ChatGPT. The server
process must have access to that login through its `HOME` / `CODEX_HOME` or existing
`CODEX_ACCESS_TOKEN` configuration. Credentials are never returned to the browser.

- `PHARMACY_AGENT_CODEX_PATH`: executable path (default: `codex`).
- OCR defaults to `gpt-6-astra` with `model_reasoning_effort="medium"`.
- `PHARMACY_PURCHASE_OCR_CODEX_MODEL`: optional OCR-specific model override.
  `PHARMACY_AGENT_CODEX_MODEL` continues to control the embedded agent only.
- `PHARMACY_AGENT_CODEX_TIMEOUT_MS`: timeout per OCR read (default: 120 seconds).
- The UI proxy allows 300 seconds for two OCR reads and persistence. Any deployment proxy must also accommodate this request duration.

OCR working images and rendered PDF pages are staged in a private temporary
directory and removed after success or failure. The exact original upload is
archived in PostgreSQL before OCR starts. Login, process, timeout, and malformed-output
failures return errors rather than synthetic results. **Extract Draft** saves the
original and previews extracted details without creating an invoice or stock.
**Import & Add Stock** saves an invoice and
automatically receives stock only when the checks below pass.
Excel import and manual stock approvals use application/database logic, not LLMs.

## Extraction and independent verification prompts

`purchase-invoice-ocr.prompts.ts` contains both prompts and their version, returned
as `extraction.promptVersion`. Each read receives the original images; the second
read never receives the first read's answers. The prompts traverse pages and every
visible batch row, including 20+ rows, retain repeated products as separate rows,
distinguish free packs from pack size, and exclude headers and carry-forward totals.
They reread ambiguous GSTIN/batch characters without guessing from identifier format
or product knowledge, preserve printed amounts, and flag incomplete page sets.

The backend compares product name, pack size and HSN as well as supplier/invoice
identity, batch, expiry, paid/free quantities, MRP, rate, row count and payable total
across the reads. Disagreements remain review issues; neither answer silently wins.
A bill that prints no payment terms is not a review check: the model returns no bill type,
it defaults to Credit, and staff change it to Cash when needed. A printed Cash or Credit is
kept as read. Any other bill type (APPROVAL for an approval bill, UNCERTAIN for printed terms
that are unreadable or conflicting) and any bill-type flag from the model hold the bill for
review, including automatic import, because the independent read does not verify payment terms.
These changes require a backend deployment, with no database migration.

## Bills printed more than once

A file can hold an original beside an office or duplicate copy, on one page or on several.
The prompts tell every read to transcribe one copy. If a read still lists each copy,
`purchase-invoice-copies.ts` keeps one row per line only when every line repeats the same number
of times with no disagreeing printed value, no discount or adjustment is printed below the rows,
and a printed taxable or net total equals one set of rows and not all of them. The bill then carries `duplicate_invoice_copy_ignored`, which staff
confirm after comparing with the original. In every other case all rows stay, for example the same
product in two batches, or identical rows that the printed totals cover.

## Original documents

`pharmacy_purchase_invoice_documents` stores the original binary bytes (`BYTEA`),
filename, detected MIME type, byte count, SHA-256, branch, uploader and upload time.
No resizing, rotation, compression or PDF page truncation is applied to the stored
original. Storage is in the application's configured PostgreSQL database, so it
survives application restarts and does not depend on a server filesystem volume.
The existing upload limit applies (25 MB by default).

Both OCR upload routes archive first and return `sourceDocument` metadata. If OCR
fails, the error response also includes that metadata; no invoice or stock is
created. If archiving fails, OCR and automatic stock processing do not start.
`sourceDocumentId` on draft create/update links an archived upload to the invoice
in the same transaction. An original cannot be reassigned to another invoice or
linked across branches. Identical bytes are deduplicated within a branch; distinct
scans of a duplicate invoice are retained without replacing its existing originals.

Invoice responses contain document metadata, never binary contents. Authorized
users download the original through `GET /pharmacy/purchase-invoices/documents/:id`,
which checks invoice read permission and branch ownership and returns private,
non-cacheable attachment responses. `GET /pharmacy/purchase-invoices/documents`
lists the latest 20 unlinked uploads. The UI exposes **Download original** on saved
invoices and **Uploads awaiting invoice details** for extraction failures or
unsaved previews; **Use for this draft** links one when the draft is next saved.

Deploy migration `20260912_add_purchase_invoice_documents` before this code and
regenerate Prisma Client. This additive migration creates one table; it does not
rewrite existing invoices, stock or permissions. Older invoices have no original
unless it is attached/re-uploaded; previously discarded files cannot be recovered.

## Automatic intake

`POST /pharmacy/purchase-invoices/ocr/import` accepts an invoice file and the
operator-confirmed `goodsReceivedDate`. The date records physical receipt; it is
not inferred from the invoice date. It returns the extracted draft, a saved
`invoice` when available, and `automation: { status, issues }`:

- `STOCK_COMMITTED`: invoice and stock are saved.
- `SAVED_FOR_REVIEW`: invoice details are saved; specific issues need correction.
- `NOT_SAVED`: required identity, expiry or numeric values cannot be saved, or
  saving failed. The extracted form and archived original remain available for correction and retry.
- `DUPLICATE`: the same branch, supplier GSTIN and invoice number already exist.
  The existing invoice is returned without overwriting it or committing its stock.
  Reuploading identical already-linked bytes returns that invoice immediately, without rerunning OCR.

Automatic stock intake requires all existing reconciliation checks, no OCR flags,
at least 98% OCR confidence on every OCR line, a valid receipt date, whole stock
quantities, unexpired batches, positive MRP, and quantity/rate/discount agreement
with the taxable amount. A second independent read must agree on supplier GSTIN,
invoice identity/total, row count, batch, expiry, quantities, MRP and purchase rate,
and confirm page completeness. Disagreement or failure adds blocking flags; the
first read is not silently replaced. Confidence alone is insufficient. Automatic
intake also requires one active branch supplier with matching name and GSTIN.
When no row reads a GST rate and the footer prints only CGST and SGST (or only IGST),
exactly one standard slab that fits that footer within Rs 1 becomes every row's rate, and
the header gets the blocking flag `gst_rate_inferred_from_bill_total`. The footer cannot say
which products carry which rate, so staff compare the rates with the original and confirm
the check; automatic intake never posts such a bill. A footer that prints only a total GST
names no tax type, so its rows stay at 0% for staff to correct.
A row that prints one combined GST% column (for example `18.0`) is read into `gstPercent`
and split into equal CGST and SGST halves, or posted as IGST when the footer prints only IGST.
Named row rates always win over the footer. The model often returns CGST/SGST/IGST as 0 for
columns such a bill does not print, so an all-zero split beside a positive `gstPercent` counts
as unprinted; printed non-zero CGST, SGST or IGST rates still win, and a 0% row stays 0%. This
rate is read from the row, so it does not add `gst_rate_inferred_from_bill_total`. A combined
rate that is not a standard slab leaves the row at 0% with the line flag
`gst_rate_not_standard_slab`, and a printed row GST amount more than Rs 1 away from
taxable × rate keeps the rate but adds `gst_amount_disagrees_with_rate`.
A row that prints a positive GST amount but ends with no rate gets the blocking line flag
`gst_rate_missing`, so automatic import never posts it at 0% even when the amount is within the
Rs 1 line tolerance. These line flags are manual checks: staff correct the row and confirm the
invoice, and any later edit to the row brings the check back. `gst_rate_not_standard_slab` and
`gst_rate_missing` clear only once the row's CGST+SGST+IGST is a positive standard slab, or after
staff tick "This product is 0% GST" on the line; editing a rate clears that tick. A footer that prints only a GST total stores CGST, SGST and
IGST as 0; review and reconciliation treat that as unprinted, so the header split is not compared
with the GST total, while the GST total is still checked against the rows and the net payable.
Products must resolve
to exactly one active, complete master record by name, manufacturer and canonical pack size;
a unique exact name/pack match can fill a missing manufacturer from the master.
fuzzy suggestions and new master creation require human review. OCR does not
invent missing expiry dates or round confidence upward.

The invoice is saved first. Automatic review and every stock write then occur in
one serializable database transaction. Failed stock writes roll back review and
stock changes while retaining the draft. Serialization conflicts retry up to
three times. Already committed invoices cannot add stock again.

After corrections, **Save & Process** saves the edited invoice and calls
`POST /pharmacy/purchase-invoices/:id/process` to recheck it. Reported amounts remain
independent of calculations, including after rate, quantity, discount or row changes;
only an explicit reported-amount correction changes them. Quantity precision is
preserved until whole-number validation. A doctor reference is optional for
supplier invoices. Low model confidence still blocks automatic stock intake, but
staff can correct the fields, resolve flags, save and use **Mark Reviewed** followed
by **Commit Stock** without editing the model's confidence score. Expand **Amounts read from invoice** on a line or the invoice
totals to correct a reading error against the source document. Matching controls
also remain accessible for reopened drafts.

### Reviewer workflow for saved exceptions

The **Finish invoice review** section stays above the editor on desktop and mobile.
Open **Review issues** on the selected saved invoice (imported exceptions open for
editing immediately), then use this sequence:

1. Open the original invoice. Bill type is Credit unless the bill prints Cash terms; for an
   approval bill or unclear printed terms, choose the verified Cash/Credit terms. For Credit,
   enter the due date.
   Select the matching saved supplier or enter its verified name/GSTIN; check the supplier,
   not buyer, GSTIN.
2. Follow each **Go to…** link, correct the value and use **Confirm … checked**.
   A confirmation for a missing manufacturer/unit stays disabled until the field
   is filled. **Refresh Matches** can fill verified product/manufacturer/pack details;
   the stock unit can also be entered after checking the product packaging.
   Missing-page issues direct the reviewer to upload a complete document.
3. Use **Save corrections**. This updates the same invoice and recalculates its
   validation issues without adding stock. Duplicate AUTO/OCR messages from older
   records are combined for display; new automatic checks store header flags once.
4. Confirm **Goods Received Date**, then **Mark Reviewed**. This is the human review
   path for checked low-confidence OCR; it does not increase the confidence score.
5. Use **Commit Stock**, then confirm the existing stock confirmation dialog.
   Stock changes only at this final step. A committed invoice cannot be posted again.

The guide explains why review/commit are disabled and which permission is missing.
It does not grant permissions or bypass saved validation, expiry, quantity, product
matching or stock idempotency checks. Repeated **Save & Process** attempts still use
the stricter automatic criteria, including 98% confidence. They are not the manual
review path. Both backend and frontend deployment are needed for this UI and the
duplicate-message fix; no new migration is required.

Both automatic endpoints require **all three** permissions: purchase-invoice
create, review, and commit-stock. The corresponding Inventory alternatives are
`inventory:po:create`, `inventory:po:update`, and `inventory:transaction:create`.
Reception is allowed with those permissions; each operation is still checked
independently. `GET /pharmacy/purchase-invoices/capabilities` returns effective
actions; the UI disables unauthorized actions and avoids forbidden list requests.
The saved-supplier selector uses branch-scoped `GET /pharmacy/purchase-invoices/suppliers`
and fills the selected name/GSTIN after the operator checks the original.
Invoice reads accept `inventory:po:read`. Existing role and user
permissions are combined without rewriting role records. Original-file storage
requires the additive migration described above.

## Learning from reviewed bills

The OCR model is hosted and never retrained. The clinic's own review decisions
correct its recurring misreads instead. Prompts and both reads are unchanged; they
still receive only the original images.

**What is stored.** After the second read, the raw machine read is saved once on the
original document (`pharmacy_purchase_invoice_documents.ocrRead`) together with any
lessons applied to it. Each extracted line gets an `ocrLineKey`
(`<documentId>:<readId>:<index>`) that survives edits and saves, so a committed line
can be paired with what the machine read. Lines without a key pair by a unique
batch, expiry and quantity. Split, added and deleted lines teach nothing. When stock
is committed, one immutable row per learnable field is written to
`pharmacy_purchase_learning_examples` in the same transaction, recording the raw
value, the committed value, who decided it (`HUMAN_REVIEW` or `AUTOMATIC`) and how:
`OCR_KEPT`, `HUMAN_CORRECTED`, `LESSON_KEPT`, `LESSON_OVERRIDDEN` or `CATALOGUE`.

**What is learnable.** Only identity spellings: the product (keyed by the read name
and canonical pack, so a lesson never crosses packs), the manufacturer, and the
supplier name for a GSTIN that belongs to one saved active supplier. GSTIN, invoice
number and date, batch, expiry, quantities, money, pack, strength and HSN are facts
of one bill and are never learned.

**How lessons are derived.** Lessons are computed when needed from the examples,
per supplier GSTIN, so retries cannot double count and a forget or product edit
takes effect at once. Only unrevoked human-reviewed outcomes count. Automatic and
catalogue outcomes never count, and a kept lesson adds to the total but is not
independent evidence. A reviewer override, or a later human decision for a
different value, restarts support.

| Tier | Rule | Effect on the next bill |
|---|---|---|
| `SUGGEST` | 1 independent correction for this supplier, or 2 from different suppliers | Returned in `learning.suggestions`; the line is unchanged |
| `APPLY` | 2 independent corrections on 2 invoices, newest decision agrees | Product, manufacturer and pack are filled from the master and the line gets the blocking flag `learned_product_needs_confirmation` (or `learned_manufacturer_needs_confirmation`, `learned_distributor_needs_confirmation`) |
| `TRUSTED` | Product or supplier name only: `APPLY`, at least 5 kept or corrected outcomes over at least 14 days, never contradicted, and the product's name, manufacturer, pack, strength, form and type unchanged since | Filled with no flag; every other automatic gate still applies |

Each application rechecks the current product: it must be active in the same branch,
and strength, dosage form, pack and manufacturer must agree with the line as read.
A failing check leaves the line as read. Each `learnedCorrections` entry is a reversible patch:
`restore` holds the form fields as read (a product lesson restores product, manufacturer and pack) and
`restoreFlags` the flags the lesson removed, so Undo puts the line back exactly as read. Applied lessons appear on the line or header
as `learnedCorrections` and in `learning.applied` on extraction and import
responses. The `OCR_EXTRACTED` audit lists applied lessons; `AUTOMATIC_REVIEWED`
lists the trusted lessons a bill relied on. Set
`PHARMACY_PURCHASE_TRUSTED_LESSONS=off` (any letter case) to treat trusted lessons as `APPLY`, which
returns every learned product to human confirmation. Learning failures are logged and
extraction continues without lessons; at commit only the pure outcome calculation
may fail softly, never a database statement.

Master-match suggestions (`POST /master-matches`, optional `supplierGstin`) also use
learned names as aliases and add up to 12 points, shown as "chosen N× for this
supplier", for the product chosen for the same spelling and pack.

**Endpoints.**

- `GET /pharmacy/purchase-invoices/learning/metrics?from&to` (read permission;
  default last 8 weeks, a plain-date `to` includes that whole UTC day). Weekly totals and per-supplier rows:
  reviewer touches per 100 reviewed OCR lines (`HUMAN_CORRECTED` plus
  `LESSON_OVERRIDDEN`; this should fall), raw OCR correction rate, auto-commit rate,
  override rate (`LESSON_OVERRIDDEN / (LESSON_KEPT + LESSON_OVERRIDDEN)`), and active
  lessons by tier.
- `GET /pharmacy/purchase-invoices/learning/lessons` (read permission). Lists supplier lessons
  only; the cross-supplier (`*`) suggestions are a ranking aid derived from them and are not listed.
- `POST /pharmacy/purchase-invoices/learning/lessons/forget` with `{ lessonKey }`
  (review permission). Revokes the lesson's examples and audits `LESSON_FORGOTTEN`.
  The lesson returns only from new reviewed bills. A `*` key is refused with 400; forget the
  supplier's own lesson instead.

Deploy migration `20261124100000_purchase_ocr_learning` (additive: one table, two
nullable columns) before this backend and regenerate Prisma Client. Bills committed
before it teach nothing because their raw read was not kept.

## Railway deployment

Deploy both backend and frontend for the new endpoints, permission controls and
300-second frontend proxy timeout. With GitHub autodeploy enabled, a push to each
service's connected branch triggers its deployment, subject to watch paths and CI
settings. The repository's backend startup script (`start.sh`) and Docker
entrypoint already run `prisma migrate deploy` when `DATABASE_URL` is set; the
build generates Prisma Client. The new document migration is additive and does
not populate, delete or rewrite existing invoices or stock.

Confirm deployment logs show the document migration completed and the backend
has a working Codex ChatGPT OAuth login. For OAuth authentication, attach a private
backend volume at `/var/lib/clinic-codex` and set `CODEX_HOME` to that path. Codex
refreshes its credentials during use, so its current `auth.json` must survive
restarts and deployments. `start.sh` preserves an existing nonempty auth cache
instead of replacing refreshed credentials with an older bootstrap secret.
`CODEX_AUTH_JSON_B64` or `CODEX_ACCESS_TOKEN` can initialize an empty cache; after
server device login, these bootstrap variables are unnecessary. Keep credentials
out of source control, terminal output, and browser responses. This auth volume
is separate from invoice storage. Do not enable startup seeding for this feature.
No filesystem volume is required for originals because they live in
PostgreSQL. Uploading invoices after deployment intentionally creates original
documents/drafts, and validated processing intentionally changes stock.

`codex login status` and `/pharmacy/agent/status` inspect cached login state;
neither proves that the model accepts the credentials. If extraction fails and a
minimal model request reports HTTP 401 or token-refresh failure, renew the server
login with `codex login --device-auth` using the same `CODEX_HOME`, then verify a
live model request and an extraction-only upload. Do not keep copying a rejected
auth cache into new deployments. A revoked server session still needs a fresh
sign-in even when its cache is persisted correctly.

## Live verification

From the repository root:

```sh
RUN_CODEX_LIVE_TESTS=1 npm test --workspace=backend -- --runInBand pharmacy-purchase-invoice.live.spec
```

This opt-in test generates a synthetic invoice image, invokes the real OAuth model,
and asserts invoice number, quantities, batch, expiry, price, and total. It contains
no mocks. It verifies image processing, inference, JSON parsing, and normalization;
it does not connect to a database or commit stock. Existing deterministic unit tests
for database operations remain separate and are not evidence of live DB behavior.

For dense 20-row and multiple-page coverage, run from the repository root:

```sh
RUN_CODEX_LIVE_TESTS=1 PHARMACY_AGENT_CODEX_PATH="$PWD/node_modules/.bin/codex" \
  node backend/test/purchase-ocr-evaluate.cjs /tmp/purchase-ocr-20
```

The evaluator generates a sideways 20-row JPEG, a complete two-page PDF with 20
rows, and page 2 alone. Fixtures contain synthetic supplier/buyer identities, 16
distinct products in 20 batch rows, leading-zero batches, paid/free quantities,
old/current MRP, varied rates and GST splits. It uses the real image/PDF processing,
both model reads, parsing and normalization with the production timeout defaults.
It asserts every expected field and row order, no blocking flags for the clear
complete fixtures, and an incomplete-document flag with only visible rows for the
missing-page fixture. Per-line GST/total comparisons allow one paisa of rounding;
identifiers, quantities, rates and header totals must match. Results, timings and
exact discrepancies are written to `results.json` in the output directory, and any
failed case makes the process exit nonzero. It never calls database or stock routes.

`PHARMACY_OCR_FIXTURE_MANIFEST` can point to existing `{path, mimetype, expected,
complete}` fixtures instead of generating them; omit `complete` to compare fields
without requiring a flag-free real-world document. `OCR_CASE_FILTER` selects a
filename substring for a targeted rerun. Keep customer images and raw results
outside source control. These are sampled live model checks, not a guarantee that
every photograph is readable. The workbench component regression also checks that
20 extracted rows render and survive an edit/save of the final row; its API is
mocked, so it does not establish live database persistence.

`pharmacy-purchase-invoice.database.spec.ts` exercises real PostgreSQL persistence,
duplicate uploads, concurrent processing, batch increments, transaction rollback
and branch isolation, with only OCR replaced by synthetic extracted data. Opt in
by setting `PURCHASE_AUTOMATION_TEST_DATABASE_URL` to a local PostgreSQL URL. It
creates and removes its own random schema and rejects non-local database hosts.

To test approved local invoice photos, additionally set
`PHARMACY_OCR_FIXTURE_MANIFEST` when running the live test. The manifest is a JSON
array of `{ path, expected: { invoiceNumber, netPayable, items } }`. Customer photos
and extracted records should remain outside the repository. This test performs
external OCR only; it does not save invoices or stock.

## Saving and recovery

Missing descriptive fields and a missing credit due date can be saved as review
issues. Required invoice identity, valid expiry and numeric fields must still be
corrected before server save. Drafts with outstanding issues cannot be reviewed or
committed to stock. Header OCR flags are retained in the existing reconciliation
issue storage and exposed as `ocrFlags` when reading the invoice.

Save Draft updates the current saved invoice; Edit saved draft reopens an
unreviewed invoice for corrections. Updates atomically replace lines and refuse
reviewed, committed, cancelled, or other-branch invoices. Create requests retain an
idempotency key for retries, and successful saves update the list directly.

Unfinished entries are recovered from session storage in the same browser tab,
scoped to the signed-in user and branch. Recovery is separate from a server save;
closing the tab clears that browser backup. Original files are stored on the server,
and unlinked uploads can be found again after reopening the application.
