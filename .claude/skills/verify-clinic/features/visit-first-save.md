# Visit first save

A doctor opens a new visit, either as a walk-in from Visits or from an appointment, and types into it. The first real edit creates the visit on the server, and the autosave keeps it saved from then on. If the tab closes before the 8s autosave delay, the close flush sends the create, so another browser profile finds the work and the #204 resume flow offers it again instead of starting a second visit.

## Sub-features

- `visit-first-edit-creates`: the first edit creates one `IN_PROGRESS` visit and sets the patient's primary doctor; the status line then reads "Saved".
- `visit-close-flush`: closing the tab inside the autosave delay still creates the visit (keepalive `POST /visits`), and an appointment visit sets the appointment `IN_PROGRESS`.
- `visit-resume`: another profile opening the same patient (walk-in) or the same appointment link finds the visit with its text and edits it with `PATCH`, never a second `POST`.
- `visit-no-edit-no-create`: opening a visit, a prefilled appointment (notes) and the carried-forward personal history create nothing, even after the page hides. "Start from last visit" is an explicit edit and creates one visit about 8s later.
- `visit-save-draft`: Save Draft before any autosave creates exactly once, and the next autosave is a `PATCH`. Save Draft after the autosave create is a `PATCH`. Complete Visit completes the same visit.

## How to get to it (user POV)

- Sidebar **Visits** → search the patient → **Start Visit Documentation** (a walk-in).
- Appointments → open the appointment (or the link `/dashboard/visits?patientId=<id>&appointmentId=<id>&autoStart=true`).
- Reopening the same patient from Visits shows "Resumed the visit started at <time>" with a "Start a separate visit" link.

## Driving it with Playwright

Preconditions:

- `doctor.cjs` reports `DOCTOR OK`; log in as `doctor` (Priya Menon). The driver makes its own patients and appointments with a per-run tag.
- Playwright's bundled browser may be missing. Set `CHROME_PATH=/usr/bin/google-chrome` (or any Chrome) and the driver uses it.

- **Run the whole proof.** `node .claude/skills/verify-clinic/scripts/drive-visit-first-save.cjs [--instance NAME] [--only A,B,C,D,E]`. It prints a PASS or FAIL line per check, then `PASS n/n checks · evidence <dir>`, and exits 0 only if every check passes. `A` is walk-in close and resume, `B` the same from an appointment, `C` no edit means no create, `D` open, type, Save Draft, Complete, and `E` Save Draft first.
- **Type into the form.** `#visit-chief-complaints`, `#visit-diagnosis` and `#visit-past-history` take `fill`. For a medicine, click the first `Add Row` button, fill `#rx-row-0-drug` and `getByLabel("Instructions for new medicine")`.
- **Another profile.** Each call of `openPage` makes a new browser context with its own local storage, so a second context is a second browser profile for the same doctor.
- **Close the tab.** Wait for the page to be idle, then `page.close({ runBeforeUnload: true })`, and handle the beforeunload dialog with accept.
- **Prove side effects.** `L.sql(state, ...)`: one `visits` row per patient with the typed `complaints`, `history` and `plan`; `appointments.status = 'IN_PROGRESS'` for an appointment visit; `patients."primaryDoctorId"` set; network shows exactly one `POST /api/visits` and later `PATCH /api/visits/:id`.
- **Proof artifacts.** In `output/verify-clinic/evidence/<stamp>-visit-first-save/`: `result.json` and the `A1..E3` screenshots.

## Gotchas

- The stack copies the frontend sources when it launches. After changing the form, stop and relaunch before driving.
- A tab that is busy rendering when it closes can be torn down by the browser before its `pagehide` handlers run, so the close flush is lost. A dev build under load does this intermittently when the tab is closed within milliseconds of the last keystroke. The driver waits for the page to be idle first; a real person closing the tab does the same.
- Appointments need a date as `YYYY-MM-DD` and a slot that is still in the future in IST, and a slot can be booked once per doctor. The driver picks the next free half hour.
- The first request to a freshly launched stack compiles the Visits page (about 7s), so the first scenario is slow.
- `/auth/login` returns 429 after 5 calls a minute. The driver reuses one login (`lib.openPage`).
