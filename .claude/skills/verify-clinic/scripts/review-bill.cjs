// Shared by record-review-video.cjs and drive-suggested-fixes.cjs: four saved medicines, a saved supplier and one bill that
// raises every kind of suggested fix without OCR. A saved intake draft carries the flags and learned corrections a scan
// would have added, and the app restores it from its `intake=<id>` link.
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
const newSupplierGstin = () => withCheckDigit(`29FRESH${String(Date.now() % 10000).padStart(4, "0")}A1Z`);

// A one-line bill from a supplier that is not saved yet, so the only suggestion is "Save <name> as a new supplier".
function newSupplierBillOf(tag) {
  const { header, lines } = billOf(tag);
  const [first] = lines;
  const line = { ...first, productName: "Dolo 650 Tablet", manufacturer: "Micro Labs", packSize: "15", ocrFlags: "", batchNumber: `N${tag}`.toUpperCase() };
  const gstin = newSupplierGstin();
  return {
    header: { ...header, distributorName: `Fresh Pharma ${tag}`, distributorGstin: gstin, invoiceNumber: `NEW-${tag}`, goodsReceivedDate: header.invoiceDate },
    lines: [line], originalAmounts: { taxableAmount: 1000, totalGst: 120, netPayable: 1120 }, invoiceNumber: `NEW-${tag}`, gstin,
  };
}

async function seedBill(page, state, tag, { newSupplier = false } = {}) {
  if (!newSupplier) {
    const supplier = await api(page, "POST", "/pharmacy/purchase-invoices/suppliers", { ...SUPPLIER, verified: true });
    if (supplier.status >= 400) throw Error(`saving the supplier returned ${supplier.status}: ${JSON.stringify(supplier.body)}`);
  }
  const bill = newSupplier ? newSupplierBillOf(tag) : billOf(tag);
  const saved = await api(page, "POST", "/inventory/workspace/intake", {
    requestKey: `seed-${newSupplier ? "new-" : ""}${tag}`, channel: "MANUAL", documentIds: [],
    payload: { header: bill.header, lines: bill.lines, editingId: null, headerFlags: "", ocrSummary: null, originalAmounts: bill.originalAmounts, sourceDocument: null, additionalSourceIds: [], workflowReceiptId: "" },
  });
  if (saved.status >= 400 || !saved.body?.id) throw Error(`saving the intake draft returned ${saved.status}: ${JSON.stringify(saved.body)}`);
  return { ...bill, intakeId: saved.body.id, url: `${state.base}/dashboard/inventory?area=purchases&view=intake&intake=${saved.body.id}` };
}

module.exports = { MEDS, SUPPLIER, ensureDrugs, seedBill, api };
