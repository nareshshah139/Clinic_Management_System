#!/usr/bin/env node
// Measures how long the purchase-bill review is for a one-product bill with a saved supplier and matching totals, at the
// size a pharmacist's desktop gives it. It seeds the bill as a saved intake draft (no OCR), opens its review and prints
// main.scrollHeight, the button and input counts and the height of each section, so a change that adds or removes
// review chrome can be compared before and after. Run it against an instance launched from each revision.
// Usage: node .claude/skills/verify-clinic/scripts/measure-review-height.cjs [--instance NAME] [--fix] [--no-scan] [--viewport WxH] [--out FILE.json]
//   --fix      adds a second OCR read on the batch number, so the bill shows "1 fix to apply" as a scanned bill often does.
//   --no-scan  leaves out the original upload. By default a small image is uploaded (extraction fails in this stack by design, but the
//              original is archived) and attached as the bill's source document, as a scan leaves it.
const fs = require("node:fs");
const { chromium } = require("playwright");
const L = require("./lib.cjs");
const { MEDS, SUPPLIER, ensureDrugs, api } = require("./review-bill.cjs");

const withFix = L.flag("fix");
const withScan = !L.flag("no-scan");
const out = L.arg("out");
const [vw, vh] = L.arg("viewport", "1485x812").split("x").map(Number);
const tag = `H${Date.now().toString(36)}`.toUpperCase();
const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function oneLineBill() {
  const med = MEDS[0];
  const batch = `B1${tag}`.toUpperCase();
  const line = {
    localId: `seed-${tag}-1`, serialNumber: "1", productName: med.name, manufacturer: med.manufacturerName, packSize: "15", packUnitType: "Strip", hsnCode: "30049099",
    batchNumber: batch, expiryMonth: "12", expiryYear: "2028", quantityPurchased: "10", freeQuantity: "0", mrp: "150", oldMrp: "", discountPercent: "0",
    specialDiscountPercent: "0", schemeAmount: "0", purchaseRate: "100", cgstPercent: "6", sgstPercent: "6", igstPercent: "0", ocrConfidence: "",
    ocrFlags: withFix ? `independent_read_disagrees_batchNumber=${encodeURIComponent(`${batch}0`)}` : "",
  };
  const header = {
    distributorName: SUPPLIER.name, distributorAddress: "", distributorGstin: SUPPLIER.gstNumber, distributorDlNo: "20B-TS/HYD/2023-1", distributorFoodLicense: "",
    invoiceNumber: `H-${tag}`, invoiceDate: day(0), goodsReceivedDate: day(0), billType: "CASH", dueDate: "", eWayBillNo: "", casesTransport: "", lrNo: "",
    salesmanName: "", salesmanContact: "", buyerCode: "", doctorNameOrRegNo: "", urcCode: "", handwrittenNotes: "", source: "MANUAL", tradeDiscount: "0",
    specialDiscount: "0", cashDiscount: "0", damageAdjustment: "0", visibilityAmount: "0", creditDebitAdjustment: "0", tcsAmount: "0", rounding: "0",
  };
  return { header, lines: [line], originalAmounts: { grossAmount: 1000, taxableAmount: 1000, totalGst: 120, netPayable: 1120 } };
}

(async () => {
  const state = L.loadState();
  const browser = await chromium.launch();
  await ensureDrugs(browser, state);
  const { page } = await L.openPage(browser, state, "pharmacist", { viewport: { width: vw, height: vh } });
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const supplier = await api(page, "POST", "/pharmacy/purchase-invoices/suppliers", { ...SUPPLIER, verified: true });
  if (supplier.status >= 400 && supplier.status !== 409) throw Error(`saving the supplier returned ${supplier.status}: ${JSON.stringify(supplier.body)}`);
  const bill = oneLineBill();
  let sourceDocument = null, ocrSummary = null;
  if (withScan) {
    // A 1x1 PNG. The upload is archived before extraction fails, so the original is listed as awaiting an invoice.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await page.evaluate(async (data) => {
      const form = new FormData();
      form.append("file", new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/png" }), "measure-bill.png");
      await fetch("/api/pharmacy/purchase-invoices/ocr/extract", { method: "POST", body: form });
    }, png);
    const documents = await api(page, "GET", "/pharmacy/purchase-invoices/documents");
    sourceDocument = (documents.body?.rows || documents.body || []).find((doc) => doc.fileName === "measure-bill.png") || null;
    if (!sourceDocument) throw Error(`the archived upload was not listed: ${JSON.stringify(documents.body).slice(0, 300)}`);
    ocrSummary = { fileName: "measure-bill.png", pageCount: 1, includedPageCount: 1 };
  }
  const saved = await api(page, "POST", "/inventory/workspace/intake", {
    requestKey: `measure-${tag}`, channel: withScan ? "OCR" : "MANUAL", documentIds: sourceDocument ? [sourceDocument.id] : [],
    payload: { ...bill, editingId: null, headerFlags: "", ocrSummary, sourceDocument, additionalSourceIds: [], workflowReceiptId: "" },
  });
  if (saved.status >= 400 || !saved.body?.id) throw Error(`saving the intake draft returned ${saved.status}: ${JSON.stringify(saved.body)}`);
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake&intake=${saved.body.id}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.locator("#purchase-review-checklist").waitFor({ timeout: 180000 });
  await page.getByText("Check bill total").first().waitFor({ timeout: 60000 });
  await page.waitForLoadState("networkidle", { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const result = await page.evaluate(() => {
    const main = document.querySelector("main");
    const visible = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && !el.closest("details:not([open]) > :not(summary)"); };
    const height = (selector) => { const el = document.querySelector(selector); return el ? Math.round(el.getBoundingClientRect().height) : null; };
    const heading = (text) => [...main.querySelectorAll("h3,h4,h5,summary")].find((el) => el.textContent.trim().startsWith(text));
    const around = (text, levels = 1) => { let el = heading(text); for (let i = 0; el && i < levels; i += 1) el = el.parentElement; return el ? Math.round(el.getBoundingClientRect().height) : null; };
    return {
      scrollHeight: main.scrollHeight,
      pageOverflowsX: document.documentElement.scrollWidth > window.innerWidth,
      buttons: main.querySelectorAll("button").length,
      inputs: main.querySelectorAll("input, select, textarea").length,
      visibleButtons: [...main.querySelectorAll("button")].filter(visible).length,
      visibleInputs: [...main.querySelectorAll("input, select, textarea")].filter(visible).length,
      sections: {
        finishThisPurchase: height("#purchase-recovery-panel"),
        checkBeforeAddingStock: height("#purchase-review-checklist"),
        supplier: height('[aria-labelledby="purchase-supplier-title"]'),
        distributorBill: height('[aria-labelledby="purchase-bill-details-title"]') ?? around("Distributor Bill", 3),
        checkBillTotal: height("#purchase-totals") ?? around("Check bill total", 3),
      },
      sectionDetails: [...main.querySelectorAll("details")].filter((el) => !el.parentElement.closest("details:not([open])")).map((el) => `${el.open ? "open  " : "closed"} ${Math.round(el.getBoundingClientRect().height)}px ${el.querySelector("summary")?.textContent.trim().replace(/\s+/g, " ").slice(0, 70)}`),
      // The review form and the original-invoice panel sit side by side at this width; the taller one sets the page height.
      columns: (() => {
        const panel = main.querySelector('[aria-label="Original invoice and captured sources"]');
        const form = panel?.parentElement?.firstElementChild;
        const blocks = (el) => [...el.children].filter((child) => child.getBoundingClientRect().height > 0).map((child) => `${Math.round(child.getBoundingClientRect().height)}px ${child.tagName.toLowerCase()} ${child.textContent.trim().replace(/\s+/g, " ").slice(0, 50)}`);
        return panel && form && form !== panel ? { form: Math.round(form.getBoundingClientRect().height), originalInvoicePanel: Math.round(panel.getBoundingClientRect().height), formBlocks: blocks(form.querySelector('[aria-label="Invoice details and products"]')?.parentElement || form) } : null;
      })(),
      hasRecoverInline: !!main.querySelector('[aria-label="Interrupted import recovery"]'),
      text: { restored: /Restored the saved intake/.test(main.innerText), originalSaved: /Original file saved/.test(main.innerText) },
    };
  });
  const report = { tag, instance: L.arg("instance", "default"), gitHead: state.gitHead, withFix, withScan, viewport: `${vw}x${vh}`, pageOverflowsX: result.pageOverflowsX, ...result };
  console.log(JSON.stringify(report, null, 2));
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
  await page.setViewportSize({ width: vw, height: Math.min(result.scrollHeight + 200, 12000) });
  await page.waitForTimeout(800);
  const shot = (out || `/tmp/measure-${report.instance}`).replace(/\.json$/, "") + ".png";
  await page.screenshot({ path: shot, fullPage: true });
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
