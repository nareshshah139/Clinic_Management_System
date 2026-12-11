#!/usr/bin/env node
// Proves the verification table fits: it opens bills in the table at 1440x900, 1280x800, 1024x768, 768x1024 and 390x844,
// once at the default text size and once with larger text, and fails when
//   - a value cell is cut off: a field whose value overflows its box by more than 1px in either direction (text cells wrap),
//     or a date or select narrower than its whole date or option,
//   - any text in the table or the bar can be cut by an ellipsis or a line clamp, or is wider than its own box (its scroll
//     width over its client width), whether the box hides it or lets it spill,
//   - any text starts left of or ends right of a box that holds it, which scroll widths cannot see on the left edge,
//   - a machine key (snake_case or camelCase, such as "missing_taxableAmount") shows on the screen, in a title or in an
//     accessible name,
//   - a check message has less than 8em of its own font size to wrap in (a sentence in a narrow quantity cell),
//   - a label (column heading, caption) breaks inside a word, or, at 1440 with default text, any value or text token of up
//     to 16 characters (a typical batch, invoice number, quantity or amount) wraps at all,
//   - an amount is not in the table's one format, en-IN with two decimals, in a money cell or in the table's text,
//   - page text shows below the pinned bar, with the table scrolled to its top and with the totals row behind the bar,
//   - the table is wider than the box that holds it (or the page is wider than the window), or
//   - the action bar at 390px is taller than 120px, scaled by the text size (150px at a 20px root).
// Larger text sets the root font-size to 20px, as a browser's "Large" font setting does; the app adds its own screen
// increase (`--app-text-increase`) on top, and the table's sizes are rem plus that increase, so both grow. Each
// combination is checked with every row's detail closed and then open, on four saved bills: the four-line bill with every
// kind of suggested fix (review-bill.cjs); a three-line bill of long names, long batches and eight-digit amounts; a bill
// as a scan of a bill with no printed totals reads it (header flags, an unsaved supplier, a credit bill with no due date);
// and the fixes bill with a row another user verified, whose name is long, so its status names that verifier.
// Usage: node check-review-fit.cjs [--instance NAME]
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const { arg, loadState, evidenceDir, openPage, checker } = require("./lib.cjs");
const { ensureDrugs, seedBill } = require("./review-bill.cjs");
const T = require("./review-table.cjs");

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 }, { name: "1280", width: 1280, height: 800 }, { name: "1024", width: 1024, height: 768 },
  { name: "768", width: 768, height: 1024 }, { name: "390", width: 390, height: 844, phone: true },
];
// A long display name for the user who verifies a row of the verified bill, as a real clinic's staff names run.
const VERIFIER = { firstName: "Venkata Subrahmanya", lastName: "Vasudevan Raghunathan" };
const TEXT = [{ name: "default text" }, { name: "larger text", rootSize: "20px" }];
const MAX_PHONE_BAR = 120;
const barLimit = (text) => Math.round(MAX_PHONE_BAR * (parseFloat(text.rootSize ?? "16px") / 16));
// Ten characters, so the fixes bill's batches are 12 characters ("B1" + tag), its second-read batch fix 13 and its invoice
// number 14: the lengths a typical bill prints, which must sit on one line at 1440 with default text.
const tag = `${Date.now().toString(36).toUpperCase()}Q7`.slice(-10);

/** Opens every closed row detail through its own button; the phone shows only the line buttons. */
async function openDetails(page) {
  for (const name of [/^Bill header details$/, /^Line \d+ details$/, /^Totals details$/]) {
    const toggles = page.getByRole("button", { name });
    for (let i = 0; i < (await toggles.count()); i++) {
      const toggle = toggles.nth(i);
      if ((await toggle.isVisible().catch(() => false)) && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    }
  }
  await page.waitForTimeout(300);
}

/**
 * The fixes bill as another user leaves it: the owner, renamed to a long name, verifies every row the table lets through and
 * saves the draft, so the pharmacist sees "Verified · by <that name>".
 */
async function seedVerified(browser, state, tag) {
  const url = new URL(process.env.STACK_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:5432/clinic_stack");
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", url.hostname, "-p", url.port || "5432", "-U", decodeURIComponent(url.username), "-d", url.pathname.slice(1), "-c",
    `UPDATE "${state.schema}".users SET "firstName" = '${VERIFIER.firstName}', "lastName" = '${VERIFIER.lastName}' WHERE id = '${state.users.owner.id}'`], { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) } });
  const { context, page } = await openPage(browser, state, "owner", { viewport: { width: 1440, height: 900 } });
  await page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const bill = await seedBill(page, state, `${tag}V`);
  await page.goto(bill.url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await T.header(page).waitFor({ timeout: 180000 });
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
  await page.waitForTimeout(800);
  if (!(await T.verifyRows(page, { wait: 5000 }))) throw Error("the owner could verify no row of the fixes bill");
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/inventory/workspace/intake") && r.request().method() === "POST" && r.ok(), { timeout: 30000 }),
    page.getByRole("button", { name: "Save draft" }).click(),
  ]);
  await context.close();
  return bill;
}

// Fix buttons and other controls that leave the table's box count as the table being wider than its box: the page's own
// scroll width can stay at the window width while part of the table is clipped or unreachable.
const overflowing = (page) => page.evaluate(() => {
  const table = document.querySelector("#purchase-line-items [data-review-row]").parentElement;
  const box = table.getBoundingClientRect();
  return [...table.querySelectorAll("*")]
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest("details:not([open]) > :not(summary)") && !el.closest(".sr-only") && r.right > box.right + 1; })
    .slice(0, 6).map((el) => ({ tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 48), right: Math.round(el.getBoundingClientRect().right), tableRight: Math.round(box.right) }));
});

async function measure(browser, state, dir, bill, billName, view, text, c) {
  const { context, page } = await openPage(browser, state, "pharmacist", { viewport: { width: view.width, height: view.height }, ...(view.phone && { isMobile: true, hasTouch: true }) });
  await page.goto(bill.url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await T.header(page).waitFor({ timeout: 180000 });
  await page.waitForFunction(() => !document.body.innerText.includes("Checking inventory…"), null, { timeout: 90000 });
  if (text.rootSize) await page.evaluate((rootSize) => { document.documentElement.style.fontSize = rootSize; }, text.rootSize);
  await page.waitForTimeout(800);
  const out = [];
  for (const state of ["details closed", "details open"]) {
    if (state === "details open") await openDetails(page);
    const label = `[${billName} · ${view.name} · ${text.name} · ${state}]`;
    const cut = await T.cutOffCells(page);
    c.ok(`${label} no value cell is cut off`, cut.length === 0, cut.slice(0, 8));
    const wide = await T.tableWidth(page);
    const spill = await overflowing(page);
    c.ok(`${label} the table is no wider than its box`, wide.table.scrollWidth <= wide.table.clientWidth + 1 && wide.section.scrollWidth <= wide.section.clientWidth + 1 && wide.page.scrollWidth <= wide.page.innerWidth && spill.length === 0, { ...wide, spill });
    const clipped = await T.clippedText(page);
    c.ok(`${label} no text is cut by an ellipsis or wider than its box`, clipped.length === 0, clipped.slice(0, 8));
    const escaped = await T.escapedText(page);
    c.ok(`${label} no text runs past either edge of a box that holds it`, escaped.length === 0, escaped.slice(0, 8));
    const keys = await T.rawKeys(page);
    c.ok(`${label} no machine key shows on the screen`, keys.length === 0, keys.slice(0, 8));
    const narrow = await T.narrowMessages(page);
    c.ok(`${label} every check message has at least 8em to wrap in`, narrow.length === 0, narrow.slice(0, 8));
    const values = view.name === "1440" && !text.rootSize;
    const broken = await T.brokenWords(page, { values });
    c.ok(`${label} no label breaks inside a word${values ? " and no value of up to 16 characters wraps" : ""}`, broken.length === 0, broken);
    const raw = await T.rawAmounts(page);
    c.ok(`${label} every amount shows as en-IN with two decimals`, raw.length === 0, raw);
    const under = [];
    for (const place of ["table top", "totals behind the bar"]) {
      await page.evaluate((place) => {
        const main = document.querySelector("main");
        const target = place === "table top" ? document.querySelector("#purchase-line-items") : document.querySelector("#review-row-totals");
        const top = target.getBoundingClientRect().top;
        main.scrollTop += place === "table top" ? top : top - (innerHeight - 24);
      }, place);
      await page.waitForTimeout(150);
      under.push(...(await T.underBar(page)).map((hit) => ({ place, ...hit })));
    }
    c.ok(`${label} no page text shows below the pinned bar`, under.length === 0, under.slice(0, 6));
    const bar = await T.barState(page);
    if (view.phone) c.ok(`${label} the bar is at most ${barLimit(text)}px tall`, bar.height !== null && bar.height <= barLimit(text), bar);
    out.push({ state, clipped: clipped.length, escaped: escaped.length, rawKeys: keys.length, narrowMessages: narrow.length, brokenWords: broken.length, rawAmounts: raw.length, underBar: under.length, cutOff: cut.length, cutCells: cut.map((cell) => `${cell.field} "${cell.value}" ${cell.scrollWidth}/${cell.clientWidth}`), tableScroll: wide.table.scrollWidth, tableClient: wide.table.clientWidth, spill: spill.length, barHeight: bar.height });
    await page.locator("#purchase-line-items").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await T.bill(page).locator("[data-review-row]").first().locator("xpath=..").screenshot({ path: path.join(dir, `${billName}-${view.name}-${text.name.replace(/\s+/g, "-")}-${state.replace(/\s+/g, "-")}.png`) }).catch(() => {});
  }
  await context.close();
  return { bill: billName, viewport: view.name, text: text.name, states: out };
}

(async () => {
  const state = loadState(arg("instance", "default"));
  const dir = evidenceDir("review-fit");
  const c = checker();
  const browser = await chromium.launch();
  const results = [];
  try {
    await ensureDrugs(browser, state);
    const seeder = await openPage(browser, state, "pharmacist", { viewport: { width: 1280, height: 900 } });
    await seeder.page.goto(`${state.base}/dashboard/inventory?area=purchases&view=intake`, { waitUntil: "domcontentloaded", timeout: 180000 });
    const bills = { fixes: await seedBill(seeder.page, state, tag), long: await seedBill(seeder.page, state, `${tag}F`, { fit: true }), scan: await seedBill(seeder.page, state, `${tag}S`, { scan: true }) };
    await seeder.context.close();
    bills.verified = await seedVerified(browser, state, tag);
    for (const [billName, bill] of Object.entries(bills)) for (const text of TEXT) for (const view of VIEWPORTS)
      results.push(await measure(browser, state, dir, bill, billName, view, text, c).catch((e) => (c.ok(`[${billName} · ${view.name} · ${text.name}] run completed`, false, e.message.split("\n")[0]), { error: e.message })));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ instance: state.name, base: state.base, gitHead: state.gitHead, checks: c.checks, results }, null, 2));
  const rows = results.flatMap((r) => (r.states ?? []).map((s) => `| ${r.bill} | ${r.viewport} | ${r.text} | ${s.state} | ${s.cutOff} | ${s.clipped} | ${s.escaped} | ${s.rawKeys} | ${s.brokenWords} | ${s.rawAmounts} | ${s.underBar} | ${s.tableScroll} / ${s.tableClient} | ${s.spill} | ${s.barHeight ?? "n/a"} |`));
  fs.writeFileSync(path.join(dir, "summary.md"), [
    `# Review fit — ${c.failed.length ? `FAIL (${c.failed.length}/${c.checks.length})` : `PASS (${c.checks.length} checks)`}`, "",
    `Stack ${state.base} · git ${state.gitHead ?? "unknown"}`, "",
    "| bill | width | text | rows | cut-off cells | clipped text | escaped text | machine keys | broken words | raw amounts | text below bar | table scroll / client width | controls past the table | bar height |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|", ...rows, "",
    ...c.checks.map((k) => `- ${k.ok ? "PASS" : "**FAIL**"} ${k.label}${k.ok ? "" : ` — \`${JSON.stringify(k.detail)}\``}`),
  ].join("\n"));
  console.log(`${c.failed.length ? "FAIL" : "PASS"} ${c.checks.length - c.failed.length}/${c.checks.length} checks · evidence ${dir}`);
  process.exit(c.failed.length ? 1 : 0);
})();
