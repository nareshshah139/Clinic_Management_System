// Shared by the review drivers: four saved medicines, a saved supplier and bills that raise every kind of suggested fix
// without OCR. A saved intake draft carries the flags, learned corrections and printed amounts a scan would have added,
// and the app restores it into the verification table from its `intake=<id>` link. Nothing in a draft is verified, so
// every row opens red.
const L = require("./lib.cjs");

const MEDS = [
  { name: "Dolo 650 Tablet", price: "30", manufacturerName: "Micro Labs", packSizeLabel: "strip of 15 tablets", composition1: "Paracetamol (650mg)", category: "Analgesics", dosageForm: "Tablet", strength: "650mg" },
  { name: "Augmentin 625 Duo Tablet", price: "200", manufacturerName: "GlaxoSmithKline", packSizeLabel: "strip of 10 tablets", composition1: "Amoxicillin (500mg) + Clavulanic Acid (125mg)", category: "Antibiotics", dosageForm: "Tablet", strength: "625mg" },
  { name: "Brufen 400 Tablet", price: "25", manufacturerName: "Abbott", packSizeLabel: "strip of 15 tablets", composition1: "Ibuprofen (400mg)", category: "Analgesics", dosageForm: "Tablet", strength: "400mg" },
  { name: "Pan 40 Tablet", price: "150", manufacturerName: "Alkem", packSizeLabel: "strip of 15 tablets", composition1: "Pantoprazole (40mg)", category: "Antacids", dosageForm: "Tablet", strength: "40mg" },
];

const SUPPLIER = { name: "Sri Sai Pharma Distributors", gstNumber: "36ABCDE1234F1Z1" };

async function ensureDrugs(browser, state) {
  const setup = await L.openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 800 } });
  await setup.page.goto(`${state.base}/dashboard/pharmacy/drugs`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const saved = new Set(L.sql(state, "SELECT name FROM drugs").map((row) => row.name));
  for (const m of MEDS.filter((med) => !saved.has(med.name))) {
    // The first visit compiles the page and the dialog; wait for both instead of clicking again.
    await setup.page.waitForLoadState("networkidle", { timeout: 180000 }).catch(() => {});
    await setup.page.getByRole("button", { name: "Add drug" }).first().click({ timeout: 180000 });
    await setup.page.locator("#name").waitFor({ timeout: 180000 });
    for (const [id, v] of Object.entries(m)) await setup.page.locator(`#${id}`).fill(v);
    await Promise.all([setup.page.waitForResponse((r) => r.url().endsWith("/api/drugs") && r.request().method() === "POST"), setup.page.getByRole("button", { name: "Add Drug" }).click()]);
    await setup.page.getByRole("dialog").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  }
  await setup.context.close();
}

async function api(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const response = await fetch(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }, { method, path, body });
}

const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function billOf(tag) {
  const secondRead = (value) => `=${encodeURIComponent(value)}`;
  const learned = { field: "product", from: "BRUFEN 400MG TAB", to: "Brufen 400 Tablet", support: 3, tier: "APPLY", restore: { productName: "BRUFEN 400MG TAB" }, applied: { productName: "Brufen 400 Tablet" }, restoreFlags: [] };
  const batch = (n) => `B${n}${tag}`.toUpperCase();
  const line = (n, overrides) => ({
    localId: `seed-${tag}-${n}`, serialNumber: String(n), productName: "", manufacturer: "", packSize: "15", packUnitType: "Strip", hsnCode: "30049099", batchNumber: batch(n),
    expiryMonth: "12", expiryYear: "2028", quantityPurchased: "10", freeQuantity: "0", mrp: "150", oldMrp: "", discountPercent: "0", specialDiscountPercent: "0",
    schemeAmount: "0", purchaseRate: "100", cgstPercent: "6", sgstPercent: "6", igstPercent: "0", ocrConfidence: "", ocrFlags: "", ...overrides,
  });
  const lines = [
    line(1, { productName: "DOLO-650 TAB 15S", ocrFlags: `independent_read_disagrees_batchNumber${secondRead(`${batch(1)}0`)}` }),
    line(2, { productName: "AUGMNTIN DUO 625MG TABS 10S", packSize: "10", ocrFlags: `independent_read_disagrees_mrp${secondRead("160")}` }),
    line(3, { productName: "Brufen 400 Tablet", ocrFlags: "learned_product_needs_confirmation", learnedCorrections: JSON.stringify([learned]) }),
    line(4, { productName: "PAN-40 TAB 15S" }),
  ];
  const header = {
    distributorName: "Sri Sai Pharma", distributorAddress: "", distributorGstin: SUPPLIER.gstNumber, distributorDlNo: "20B-TS/HYD/2023-1", distributorFoodLicense: "",
    invoiceNumber: `FIX-${tag}`, invoiceDate: day(0), goodsReceivedDate: day(-1), billType: "CASH", dueDate: "", eWayBillNo: "", casesTransport: "", lrNo: "",
    salesmanName: "", salesmanContact: "", buyerCode: "", doctorNameOrRegNo: "", urcCode: "", handwrittenNotes: "", source: "MANUAL", tradeDiscount: "0",
    specialDiscount: "0", cashDiscount: "0", damageAdjustment: "0", visibilityAmount: "0", creditDebitAdjustment: "0", tcsAmount: "0", rounding: "0",
  };
  return { header, lines, originalAmounts: { taxableAmount: 4000, totalGst: 480, netPayable: 4480.4 }, invoiceNumber: header.invoiceNumber, batches: lines.map((row) => row.batchNumber) };
}

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const withCheckDigit = (first14) => {
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return first14 + GSTIN_CHARS[(36 - (sum % 36)) % 36];
};
// The new supplier's name and the PAN part of its GSTIN are random, so a rerun's supplier is never a close match of one an
// earlier run saved (a close match would be offered as a saved-supplier fix instead of "Save as new supplier").
const pick = (chars) => chars[Math.floor(Math.random() * chars.length)];
const letters = (n) => Array.from({ length: n }, () => pick("ABCDEFGHIJKLMNOPQRSTUVWXYZ")).join("");
const newSupplierGstin = () => withCheckDigit(`29${letters(5)}${Array.from({ length: 4 }, () => pick("0123456789")).join("")}${letters(1)}1Z`);
const newSupplierName = () => `${letters(6)} ${letters(7)}`;

// A one-line bill from a supplier that is not saved yet, so the only suggestion is "Save <name> as a new supplier".
function newSupplierBillOf(tag) {
  const { header, lines } = billOf(tag);
  const [first] = lines;
  const line = { ...first, productName: "Dolo 650 Tablet", manufacturer: "Micro Labs", packSize: "15", ocrFlags: "", batchNumber: `N${tag}`.toUpperCase() };
  const gstin = newSupplierGstin();
  const supplierName = newSupplierName();
  return {
    header: { ...header, distributorName: supplierName, distributorGstin: gstin, invoiceNumber: `NEW-${tag}`, goodsReceivedDate: header.invoiceDate },
    lines: [line], originalAmounts: { taxableAmount: 1000, totalGst: 120, netPayable: 1120 }, invoiceNumber: `NEW-${tag}`, gstin, supplierName,
  };
}

// Three saved medicines on one bill that prints a single combined GST amount: every line reads 0% and the printed GST total is
// 18% of the taxable total, so the review offers one bill-wide choice between CGST 9% + SGST 9% and IGST 18%.
function combinedGstBillOf(tag) {
  const { header, lines } = billOf(tag);
  const names = ["Dolo 650 Tablet", "Brufen 400 Tablet", "Pan 40 Tablet"];
  const quantities = [10, 20, 5];
  const rows = quantities.map((qty, i) => ({ ...lines[i], localId: `gst-${tag}-${i + 1}`, productName: names[i], manufacturer: "", ocrFlags: "", learnedCorrections: undefined, quantityPurchased: String(qty),
    cgstPercent: "0", sgstPercent: "0", igstPercent: "0", batchNumber: `G${i + 1}${tag}`.toUpperCase() }));
  const taxable = quantities.reduce((sum, qty) => sum + qty * 100, 0);
  const items = quantities.map((qty) => ({ taxableAmount: qty * 100, gstAmount: 0, lineTotal: qty * 118 }));
  return {
    header: { ...header, invoiceNumber: `GST-${tag}`, goodsReceivedDate: header.invoiceDate, distributorName: SUPPLIER.name }, lines: rows, invoiceNumber: `GST-${tag}`,
    originalAmounts: { grossAmount: taxable, taxableAmount: taxable, totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: taxable * 0.18, netPayable: taxable * 1.18, items },
  };
}

// Three lines built to stress the table's width: long product names, long batches, and amounts of eight and nine digits.
function fitBillOf(tag) {
  const { header, lines } = billOf(tag);
  const names = ["DERMA ULTRA HYDRATING MOISTURISING CREAM FOR DRY SENSITIVE SKIN 200 G TUBE", "Brufen 400 Tablet", "VITAMIN D3 60000 IU CHOLECALCIFEROL SOFT GELATIN CAPSULES STRIP OF 4"];
  const rows = [[12000, "12345.50", "IGST"], [800, "4321.25", "SPLIT"], [15, "99.99", "SPLIT"]].map(([qty, rate, gst], i) => ({ ...lines[i], localId: `fit-${tag}-${i + 1}`, productName: names[i], manufacturer: "", ocrFlags: "", learnedCorrections: undefined,
    quantityPurchased: String(qty), freeQuantity: String(qty / 10), purchaseRate: rate, mrp: "99999.99", batchNumber: `BATCH-2026-LONG-${i + 1}${tag}`.toUpperCase(), expiryMonth: "12", expiryYear: "2031", hsnCode: "33049990",
    cgstPercent: gst === "IGST" ? "0" : "9", sgstPercent: gst === "IGST" ? "0" : "9", igstPercent: gst === "IGST" ? "18" : "0" }));
  const taxable = 12000 * 12345.5 + 800 * 4321.25 + 15 * 99.99;
  return {
    header: { ...header, invoiceNumber: `FIT-${tag}-2026-27-0001234`, goodsReceivedDate: header.invoiceDate, distributorName: SUPPLIER.name }, lines: rows, invoiceNumber: `FIT-${tag}-2026-27-0001234`,
    originalAmounts: { grossAmount: taxable, taxableAmount: taxable, totalGst: taxable * 0.18, netPayable: taxable * 1.18, items: rows.map((row) => ({ lineTotal: Number(row.quantityPurchased) * Number(row.purchaseRate) * 1.18 })) },
  };
}

// A scan as the stand-in scanner reads a bill that prints no totals: an unsaved supplier whose GSTIN fails its check digit,
// a credit bill with no due date (so Bill Type and Due Date both offer "Due <date>" and "No due date"), two products not in
// inventory, and the header flags such a scan raises, which the review must name in plain words.
function scanBillOf(tag) {
  const { header, lines } = billOf(tag);
  const names = ["Synthocet 10 Tablet", "Placebrin 5 Capsule"];
  const rows = [[10, "120"], [5, "80"]].map(([qty, rate], i) => ({ ...lines[i], localId: `scan-${tag}-${i + 1}`, productName: names[i], manufacturer: "Synthetic Labs", packSize: "10", ocrFlags: "",
    learnedCorrections: undefined, quantityPurchased: String(qty), purchaseRate: rate, mrp: String(Number(rate) * 1.5), batchNumber: `SYN-${"AB"[i]}${tag.slice(-5)}`.toUpperCase() }));
  return {
    header: { ...header, distributorName: "Synthetic Wellness Distributors", distributorGstin: "36ABCDE1234F1Z5", invoiceNumber: `SYN-NOTOT-${tag}`, invoiceDate: day(-3), goodsReceivedDate: day(0), billType: "CREDIT", dueDate: "" },
    lines: rows, invoiceNumber: `SYN-NOTOT-${tag}`, originalAmounts: {},
    headerFlags: "missing_netPayable, missing_taxableAmount, independent_read_disagrees_netPayable=1792",
  };
}

async function seedBill(page, state, tag, { newSupplier = false, combinedGst = false, fit = false, scan = false } = {}) {
  if (!newSupplier) {
    const supplier = await api(page, "POST", "/pharmacy/purchase-invoices/suppliers", { ...SUPPLIER, verified: true });
    if (supplier.status >= 400 && supplier.status !== 409) throw Error(`saving the supplier returned ${supplier.status}: ${JSON.stringify(supplier.body)}`);
  }
  const bill = newSupplier ? newSupplierBillOf(tag) : combinedGst ? combinedGstBillOf(tag) : fit ? fitBillOf(tag) : scan ? scanBillOf(tag) : billOf(tag);
  const saved = await api(page, "POST", "/inventory/workspace/intake", {
    requestKey: `seed-${newSupplier ? "new-" : combinedGst ? "gst-" : fit ? "fit-" : scan ? "scan-" : ""}${tag}`, channel: "MANUAL", documentIds: [],
    payload: { header: bill.header, lines: bill.lines, editingId: null, headerFlags: bill.headerFlags ?? "", ocrSummary: null, originalAmounts: bill.originalAmounts, sourceDocument: null, additionalSourceIds: [], workflowReceiptId: "" },
  });
  if (saved.status >= 400 || !saved.body?.id) throw Error(`saving the intake draft returned ${saved.status}: ${JSON.stringify(saved.body)}`);
  return { ...bill, intakeId: saved.body.id, url: `${state.base}/dashboard/inventory?area=purchases&view=intake&intake=${saved.body.id}` };
}

module.exports = { MEDS, SUPPLIER, ensureDrugs, seedBill, api };
