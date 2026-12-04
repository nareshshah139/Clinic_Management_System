#!/usr/bin/env node
// Proves that work typed into a never-saved visit survives the tab closing: the first edit creates the visit on the
// server, a second browser profile resumes it, and nothing is created until the doctor actually edits something.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { arg, loadState, evidenceDir, sql, openPage, recorder, checker } = require("./lib.cjs");

const state = loadState();
const only = (arg("only", "") || "").split(",").filter(Boolean);
const VIEW = { width: 1440, height: 1000 };
const tag = Date.now().toString(36).slice(-5);
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const firstHour = Number(new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false })) + 2;

const COMPLAINT = "Itchy rash on both forearms for two weeks";
const HISTORY = "Eczema as a child, worse in winter";
const DIAGNOSIS = "Atopic dermatitis";
const DRUG = "Clobetasol cream 0.05%";
const AUTOSAVE_DELAY_MS = 8000;

const dir = evidenceDir("visit-first-save");
const c = checker();
const results = [];
let browser;
let setup;
let scenarioId = "";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (label, cond, detail) => c.ok(`[${scenarioId}] ${label}`, cond, detail);
const note = (text) => { results.at(-1).notes.push(text); console.log(`NOTE [${scenarioId}] ${text}`); };

async function api(page, method, url, body) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const response = await fetch(`/api${url}`, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    { method, url, body },
  );
}
const must = (r, what) => {
  if (r.status >= 300) throw Error(`${what} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const visitsOf = (patientId) => sql(state, `SELECT id, status, "appointmentId", complaints, history, plan FROM visits WHERE "patientId"='${patientId}' ORDER BY "createdAt"`);
const apptStatus = (id) => sql(state, `SELECT status FROM appointments WHERE id='${id}'`)[0]?.status;
const primaryDoctor = (patientId) => sql(state, `SELECT "primaryDoctorId" FROM patients WHERE id='${patientId}'`)[0]?.primaryDoctorId;
const prescriptionCount = (visitId) => sql(state, `SELECT count(*)::int AS n FROM prescriptions WHERE "visitId"='${visitId}'`)[0]?.n;
const writes = (log, re) => log.writes.filter((w) => re.test(`${w.method} ${w.path}`));
const writeLines = (log) => log.writes.map((w) => `${w.method} ${w.path} ${w.status}`);
const createdBy = (log) => writes(log, /POST \/api\/visits$/).length;

// Every call to this makes a different browser profile: its own context, its own local drafts, the same doctor.
async function newProfile() {
  const { page } = await openPage(browser, state, "doctor", { viewport: VIEW });
  page.on("dialog", (d) => d.accept().catch(() => {}));
  return { page, log: recorder(page, state) };
}

function nextSlot() {
  const used = new Set(sql(state, "SELECT slot FROM appointments").map((r) => r.slot));
  for (let h = firstHour; h < 23; h++) {
    for (const [from, to] of [[`${h}:00`, `${h}:30`], [`${h}:30`, `${h + 1}:00`]]) {
      const slot = `${from.padStart(5, "0")}-${to.padStart(5, "0")}`;
      if (!used.has(slot)) return slot;
    }
  }
  throw Error("no free appointment slot left today");
}

async function makePatient(name) {
  const body = must(await api(setup, "POST", "/patients", { name, gender: "FEMALE", phone: `9${Date.now().toString().slice(-9)}`, age: 34 }), "create patient");
  await sleep(5);
  return body.id;
}

async function startWalkIn(page, name) {
  await page.goto(`${state.base}/dashboard/visits`, { waitUntil: "domcontentloaded", timeout: 240000 });
  await page.getByPlaceholder("Search name, phone, or email").fill(name);
  await page.waitForTimeout(1200);
  await page.locator("button, [role=option], li").filter({ hasText: name }).first().click();
  await page.getByRole("button", { name: "Start Visit Documentation" }).click();
  await page.getByRole("button", { name: "Save Draft" }).waitFor({ timeout: 180000 });
  await page.waitForTimeout(1500);
}

async function openByUrl(page, url) {
  await page.goto(`${state.base}${url}`, { waitUntil: "domcontentloaded", timeout: 240000 });
  await page.getByRole("button", { name: "Save Draft" }).waitFor({ timeout: 180000 });
  await page.waitForTimeout(1500);
}

async function typeVisit(page, { medicine = true } = {}) {
  await page.locator("#visit-chief-complaints").fill(COMPLAINT);
  await page.locator("#visit-diagnosis").fill(DIAGNOSIS);
  await page.locator("#visit-past-history").fill(HISTORY);
  if (!medicine) return;
  const add = page.getByRole("button", { name: "Add Row" }).first();
  await add.scrollIntoViewIfNeeded();
  await add.click();
  await page.locator("#rx-row-0-drug").fill(DRUG);
  await page.getByLabel("Instructions for new medicine").first().fill("Apply a thin layer at night");
}

const formValues = (page) => page.evaluate(() => ({
  complaint: document.querySelector("#visit-chief-complaints")?.value ?? null,
  diagnosis: document.querySelector("#visit-diagnosis")?.value ?? null,
  history: document.querySelector("#visit-past-history")?.value ?? null,
  drug: document.querySelector("#rx-row-0-drug")?.value ?? null,
  status: [...document.querySelectorAll("[role=status]")].map((e) => (e.innerText ?? e.textContent ?? "").trim()).filter(Boolean),
}));

// Close the tab the way a person does, once it has finished drawing. A tab that is still busy rendering can be torn
// down before its pagehide handlers run, which is a browser limit and hits a dev build under load most of all.
async function closeTab(page) {
  await page.evaluate(() => new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 8000 })));
  await sleep(500);
  await page.close({ runBeforeUnload: true });
}

const shot = (page, name) => page.screenshot({ path: path.join(dir, `${name}.png`) });

async function scenario(id, title, run) {
  if (only.length && !only.includes(id)) return;
  scenarioId = id;
  results.push({ id, title, notes: [] });
  console.log(`--- ${id} ${title}`);
  try {
    await run();
  } catch (e) {
    ok("ran without error", false, String(e.stack || e).slice(0, 600));
  }
}

async function typeThenCloseInsideDelay(page, log) {
  await typeVisit(page);
  const typedAt = Date.now();
  await shot(page, `${scenarioId}2-typed-before-close`);
  await closeTab(page);
  const closedAfterMs = Date.now() - typedAt;
  note(`closed ${(closedAfterMs / 1000).toFixed(1)}s after typing`);
  ok("the tab closed inside the 8s autosave delay and the page had saved nothing yet", closedAfterMs < AUTOSAVE_DELAY_MS && log.writes.length === 0, { closedAfterMs, writes: log.writes });
  await sleep(3500);
}

async function resumeAndEdit(page, log, patientId, otherLog, shotName) {
  await page.waitForTimeout(2500);
  const v = await formValues(page);
  await shot(page, shotName);
  ok("other profile shows the complaint", v.complaint === COMPLAINT, v);
  ok("other profile shows the past history", v.history === HISTORY, v);
  ok("other profile shows the medicine", v.drug === DRUG, v);
  await page.locator("#visit-diagnosis").fill(`${DIAGNOSIS} (reviewed)`);
  await page.waitForTimeout(AUTOSAVE_DELAY_MS + 2500);
  ok("editing the resumed visit saves on the same visit, with no second create", visitsOf(patientId).length === 1 && createdBy(log) === 0, { rows: visitsOf(patientId).length, writes: writeLines(log) });
  ok("the resumed form saved the edit with a PATCH", writes(log, /PATCH \/api\/visits\//).length >= 1, writeLines(log));
  ok("no 4xx or 5xx", log.failures.length + otherLog.failures.length === 0, [...log.failures, ...otherLog.failures]);
  await page.close();
}

(async () => {
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const first = await newProfile();
  setup = first.page;
  await setup.goto(`${state.base}/dashboard`, { waitUntil: "domcontentloaded", timeout: 240000 });
  const doctorId = state.users.doctor.id;

  await scenario("A", "walk-in: type into a new visit, close the tab inside the autosave delay, reopen from another profile", async () => {
    const name = `Asha Walkin ${tag}`;
    const patientId = await makePatient(name);
    const p1 = await newProfile();
    await startWalkIn(p1.page, name);
    await shot(p1.page, "A1-new-visit-before-typing");
    ok("no visit exists before the first edit", visitsOf(patientId).length === 0, visitsOf(patientId).length);
    await typeThenCloseInsideDelay(p1.page, p1.log);
    const rows = visitsOf(patientId);
    ok("the visit exists on the server after the tab closed (one row)", rows.length === 1, rows.length);
    if (rows[0]) {
      ok("it holds the complaint typed before closing", String(rows[0].complaints).includes(COMPLAINT), rows[0].complaints);
      ok("it holds the past history", String(rows[0].history).includes(HISTORY), rows[0].history);
      ok("it holds the medicine", String(rows[0].plan).includes("Clobetasol"), rows[0].plan);
      ok("it is IN_PROGRESS", rows[0].status === "IN_PROGRESS", rows[0].status);
    }
    ok("the create set the patient's primary doctor", primaryDoctor(patientId) === doctorId, primaryDoctor(patientId));
    const p2 = await newProfile();
    await startWalkIn(p2.page, name);
    await p2.page.waitForTimeout(2500);
    ok("other profile shows the visit as resumed (#204)", (await p2.page.getByText(/Resumed the visit started at/).count()) > 0);
    await resumeAndEdit(p2.page, p2.log, patientId, p1.log, "A3-other-profile-reopened");
  });

  await scenario("B", "appointment: type into a new visit, close inside the autosave delay, reopen from another profile", async () => {
    const patientId = await makePatient(`Asha Appt ${tag}`);
    const appt = must(await api(setup, "POST", "/appointments", { patientId, doctorId, date: today, slot: nextSlot(), visitType: "OPD" }), "create appointment");
    const link = `/dashboard/visits?patientId=${patientId}&appointmentId=${appt.id}&autoStart=true`;
    ok("the appointment starts not in progress", apptStatus(appt.id) !== "IN_PROGRESS", apptStatus(appt.id));
    const p1 = await newProfile();
    await openByUrl(p1.page, link);
    ok("opening the visit from the appointment creates nothing", visitsOf(patientId).length === 0 && apptStatus(appt.id) !== "IN_PROGRESS", { visits: visitsOf(patientId).length, appt: apptStatus(appt.id) });
    await typeThenCloseInsideDelay(p1.page, p1.log);
    const rows = visitsOf(patientId);
    ok("one visit linked to the appointment exists after closing", rows.length === 1 && rows[0].appointmentId === appt.id, rows.map((r) => r.appointmentId));
    ok("the appointment is IN_PROGRESS", apptStatus(appt.id) === "IN_PROGRESS", apptStatus(appt.id));
    if (rows[0]) ok("the visit holds the typed complaint and history", String(rows[0].complaints).includes(COMPLAINT) && String(rows[0].history).includes(HISTORY), rows[0]);
    const p2 = await newProfile();
    await openByUrl(p2.page, link);
    await resumeAndEdit(p2.page, p2.log, patientId, p1.log, "B1-other-profile-same-appointment");
  });

  await scenario("C", "nothing is created by opening, by a prefilled appointment or by carried-forward history; Start from last visit is an edit", async () => {
    const name = `Asha Carry ${tag}`;
    const patientId = await makePatient(name);
    const past = must(await api(setup, "POST", "/visits", {
      patientId, doctorId, complaints: [{ complaint: "Acne on the face" }],
      history: { personalHistory: "Night shifts, oily diet", pastHistory: "Eczema as a child" },
      diagnosis: [{ diagnosis: "Acne vulgaris" }], treatmentPlan: { notes: "Topical care" },
    }), "create the past visit");
    must(await api(setup, "POST", `/visits/${past.id}/complete`, { version: past.version }), "complete the past visit");
    const before = visitsOf(patientId).length;
    const p1 = await newProfile();
    await startWalkIn(p1.page, name);
    await p1.page.waitForTimeout(1500);
    const personal = await p1.page.locator("#personal-history").inputValue();
    ok("the patient's last personal history is carried into the new form", personal.includes("Night shifts"), personal);
    ok("the Start from last visit offer is on screen", (await p1.page.getByRole("button", { name: "Start from last visit" }).count()) === 1);
    await shot(p1.page, "C1-carried-personal-history-and-offer");
    await p1.page.waitForTimeout(20000);
    await p1.page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); document.dispatchEvent(new Event("visibilitychange")); });
    await sleep(2000);
    ok("after 22s of nothing typed there is still only the past visit and no POST /visits", visitsOf(patientId).length === before && createdBy(p1.log) === 0, { rows: visitsOf(patientId).length, writes: p1.log.writes });
    await p1.page.getByRole("button", { name: "Start from last visit" }).click();
    await p1.page.waitForTimeout(1500);
    await shot(p1.page, "C2-after-start-from-last-visit");
    await p1.page.waitForTimeout(AUTOSAVE_DELAY_MS + 2500);
    const rows = visitsOf(patientId);
    note(`after clicking Start from last visit and waiting about ${(AUTOSAVE_DELAY_MS + 2500) / 1000}s: visits=${rows.length}, POST /visits=${createdBy(p1.log)}`);
    ok("Start from last visit (an explicit click) creates exactly one new visit", rows.length === before + 1 && createdBy(p1.log) === 1, { rows: rows.length, writes: writeLines(p1.log) });
    await p1.page.close();

    const prefilledId = await makePatient(`Asha Prefill ${tag}`);
    const appt = must(await api(setup, "POST", "/appointments", { patientId: prefilledId, doctorId, date: today, slot: nextSlot(), visitType: "OPD", notes: "Itching since last week" }), "create appointment with a reason");
    const p2 = await newProfile();
    await openByUrl(p2.page, `/dashboard/visits?patientId=${prefilledId}&appointmentId=${appt.id}&autoStart=true`);
    await p2.page.waitForTimeout(15000);
    ok("an appointment with notes, opened and left alone for 16s, creates nothing", visitsOf(prefilledId).length === 0 && apptStatus(appt.id) !== "IN_PROGRESS" && createdBy(p2.log) === 0, { visits: visitsOf(prefilledId).length, appt: apptStatus(appt.id) });
    await p2.page.close();
  });

  await scenario("D", "normal flow end to end: open, type, autosave creates, Save Draft, Complete", async () => {
    const name = `Asha Normal ${tag}`;
    const patientId = await makePatient(name);
    const p1 = await newProfile();
    await startWalkIn(p1.page, name);
    await typeVisit(p1.page);
    await p1.page.waitForTimeout(AUTOSAVE_DELAY_MS + 2500);
    ok("autosave created the visit once", visitsOf(patientId).length === 1 && createdBy(p1.log) === 1, { rows: visitsOf(patientId).length, writes: writeLines(p1.log) });
    const v = await formValues(p1.page);
    ok("the status line reads Saved", v.status.some((s) => /^Saved/.test(s)), v.status);
    await shot(p1.page, "D1-after-autosave-create");
    await p1.page.locator("#visit-past-history").fill(`${HISTORY}, no known allergies`);
    await p1.page.getByRole("button", { name: "Save Draft" }).click();
    await p1.page.waitForTimeout(2500);
    const afterDraft = visitsOf(patientId);
    ok("Save Draft patched the same visit (still one visit, history updated)", afterDraft.length === 1 && String(afterDraft[0].history).includes("no known allergies"), afterDraft[0]);
    ok("still exactly one POST /visits", createdBy(p1.log) === 1, p1.log.writes);
    await shot(p1.page, "D2-after-save-draft");
    const complete = p1.page.getByRole("button", { name: "Complete Visit" });
    note(`Complete Visit enabled=${await complete.isEnabled()}`);
    await complete.click();
    await p1.page.waitForTimeout(4000);
    await shot(p1.page, "D3-after-complete");
    const finalRows = visitsOf(patientId);
    ok("the visit is COMPLETED", finalRows[0]?.status === "COMPLETED", finalRows[0]?.status);
    ok("one POST /visits/:id/complete and still one visit", writes(p1.log, /POST \/api\/visits\/[^/]+\/complete/).length === 1 && finalRows.length === 1, writeLines(p1.log));
    if (finalRows[0]) note(`prescriptions on the visit: ${prescriptionCount(finalRows[0].id)}`);
    ok("no 4xx or 5xx", p1.log.failures.length === 0, p1.log.failures);
    await p1.page.close();
  });

  await scenario("E", "Save Draft first (explicit create) still creates once and autosave follows on the new id", async () => {
    const name = `Asha Draft ${tag}`;
    const patientId = await makePatient(name);
    const p1 = await newProfile();
    await startWalkIn(p1.page, name);
    await typeVisit(p1.page, { medicine: false });
    await p1.page.getByRole("button", { name: "Save Draft" }).click();
    await p1.page.waitForTimeout(3000);
    ok("Save Draft created one visit", visitsOf(patientId).length === 1 && createdBy(p1.log) === 1, { rows: visitsOf(patientId).length, writes: p1.log.writes });
    await p1.page.locator("#visit-past-history").fill(`${HISTORY}, again`);
    await p1.page.waitForTimeout(AUTOSAVE_DELAY_MS + 2500);
    ok("a later edit autosaves with PATCH, with no second POST", createdBy(p1.log) === 1 && writes(p1.log, /PATCH \/api\/visits\//).length >= 1 && visitsOf(patientId).length === 1, writeLines(p1.log));
    ok("no 4xx or 5xx", p1.log.failures.length === 0, p1.log.failures);
    await p1.page.close();
  });

  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ instance: state.name, base: state.base, schema: state.schema, gitHead: state.gitHead, checks: c.checks, results }, null, 2));
  console.log(`${c.failed.length ? "FAIL" : "PASS"} ${c.checks.length - c.failed.length}/${c.checks.length} checks · evidence ${dir}`);
  await browser.close();
  process.exit(c.failed.length ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  try { await browser?.close(); } catch {}
  process.exit(1);
});
