<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Prerequisites

- Node.js `>= 18`
- npm `>= 9`
- PostgreSQL database

## Environment configuration

Create a `.env` file in the backend root and provide the required variables:

```
DATABASE_URL="postgresql://user:password@localhost:5432/clinic"
JWT_SECRET="replace-with-secure-secret"
JWT_EXPIRES_IN="1d"
# Optional – enables /visits/transcribe endpoint
OPENAI_API_KEY="sk-..."
# Optional – enables Pharmacy Agent through Codex CLI using ChatGPT/Codex auth.
# Prefer CODEX_AUTH_JSON_B64 for browser OAuth cache; use CODEX_ACCESS_TOKEN for Codex access tokens.
CODEX_AUTH_JSON_B64="base64-encoded-codex-auth-json"
CODEX_ACCESS_TOKEN="codex-access-token-from-chatgpt"
# Optional – choose the transcription model (defaults to gpt-4o-transcribe)
OPENAI_TRANSCRIBE_MODEL="gpt-4o-transcribe" # or whisper-1, gpt-4o-mini-transcribe
# Optional – 32 random bytes, base64 (openssl rand -base64 32); required to link Google Calendar and to save per-doctor WhatsApp tokens
TOKEN_ENCRYPTION_KEY="base64-encoded-32-byte-key"
# Optional – enable outbound WhatsApp via Meta Cloud
WHATSAPP_TOKEN="your-meta-whatsapp-cloud-api-token"
WHATSAPP_PHONE_NUMBER_ID="your-meta-whatsapp-phone-number-id"
# Optional – enable "Report a problem" (files GitHub issues; screenshots are committed to a branch of the attachments repo)
GITHUB_ISSUES_TOKEN="fine-grained-token-with-issues-and-contents-write"
GITHUB_ISSUES_REPO="nareshshah139/Clinic_Management_System"
GITHUB_CODE_REPO="nareshshah139/Clinic_Management_System" # where deploys are compared and pull requests read; same default as GITHUB_ISSUES_REPO
GITHUB_ISSUES_ATTACHMENTS_REPO="nareshshah139/clinic-issue-attachments" # keep private (screenshots may show patient data); this is the default
GITHUB_ISSUES_ATTACHMENTS_BRANCH="issue-attachments"
# Optional – lets the developer's GitHub comments and closes reach the reporter's inbox (see below)
GITHUB_WEBHOOK_SECRET="long-random-string"
# Optional – requests a minute per client and route before 429 (default 600; login, reset, AI and export routes have their own lower limits)
THROTTLE_GLOBAL_LIMIT="600"
# Optional – proxy hops to trust for the client address (default 1 when NODE_ENV=production, else 0); never "true"
TRUST_PROXY_HOPS="1"
# Optional – serve the API docs at /docs when NODE_ENV=production (always on outside production)
ENABLE_SWAGGER="true"
# Optional – lets Claude post announcements into the staff inbox (see below)
CLAUDE_INBOX_TOKEN="long-random-string"
```

The application performs a startup validation and will refuse to boot if `DATABASE_URL` or `JWT_SECRET` are missing. Missing optional values log helpful warnings.

### Issue replies in the inbox

Each reported issue opens an inbox thread for the reporter. A staff reply in that thread is posted to the issue as a comment, and the developer's comments and closes on GitHub arrive in the thread. Only comments from the repository's owner, members and collaborators are delivered. Without `GITHUB_WEBHOOK_SECRET` the webhook answers `503` and nothing arrives.

In the issues repo, open Settings, Webhooks, Add webhook:

- Payload URL: `<backend-base>/integrations/github/webhook`
- Content type: `application/json`
- Secret: the value of `GITHUB_WEBHOOK_SECRET`
- Events: Issues and Issue comments

To move issues to a private repo such as `nareshshah139/clinic-management-issues`:

1. Create the repo and give the `GITHUB_ISSUES_TOKEN` token Issues write access to it. Keep its read access to the code repo for deploy notices.
2. Set `GITHUB_ISSUES_REPO` to the new repo and leave `GITHUB_CODE_REPO` on the code repo.
3. Move the webhook: add it to the new repo as above, with the same secret, and delete it from the old one.
4. Close issues from pull requests with `Fixes nareshshah139/clinic-management-issues#<n>`. A bare `Fixes #<n>` no longer notifies once the two repos differ.

### Deploy notices in the inbox

When the server boots on a deploy it has not announced, it posts a message from Claude into the inbox thread of every issue closed by a pull request merged since the last announced deploy. It reads `Fixes #<issue>` (or `Fixes owner/repo#<issue>`, or an issue link) and the `## For staff` section from the pull request body, falling back to a standard line. Only issues in `GITHUB_ISSUES_REPO` count, and a bare `#<issue>` only while it equals `GITHUB_CODE_REPO`; pull requests and commits are read from `GITHUB_CODE_REPO`.
The deploy is `DEPLOY_COMMIT_SHA`, else the `RAILWAY_GIT_COMMIT_SHA` that Railway sets. With neither, or without `GITHUB_ISSUES_TOKEN`, nothing is announced, and the first deploy it sees only sets a baseline.

### Announcements from Claude

Claude can announce a change to staff in the inbox, for example after a merge. Each recipient gets a conversation of their own in the Messages tab, shown as `Claude · announcement`. They can read it and mark it read. They cannot reply.

Set `CLAUDE_INBOX_TOKEN` to a long random string and give the same value to Claude. Without it the endpoint answers `503`. A missing or wrong `Authorization: Bearer <token>` header gets `401`.

`POST /integrations/claude/announcements` takes a JSON body:

| Field | Required | Meaning |
| --- | --- | --- |
| `key` | yes | Names the announcement, for example `pr-247`. Lowercase letters, digits, `.`, `_` and `-`, starting with a letter or digit, up to 80 characters. |
| `subject` | yes | Up to 120 characters. |
| `body` | yes | Up to 4000 characters. |
| `audience` | yes | `{}` reaches every active staff member in every branch. Add `roles`, `branchIds` or `userIds` to narrow it. The filters combine with AND, and a list cannot be empty. Roles are `OWNER`, `ADMIN`, `MANAGER`, `DOCTOR`, `NURSE`, `RECEPTION`, `PHARMACIST` and `ACCOUNTANT`. |
| `dryRun` | no | `true` lists the recipients and sends nothing. |

Inactive users, patients and lab technicians never receive an announcement. The endpoint answers `400` when the audience matches nobody, and when the body has a field it does not know, so a misspelt `dryRun` cannot send by accident.

A dry run answers `{ dryRun, recipientCount, recipients }`. A send answers `{ dryRun, recipientCount, delivered, alreadyDelivered, recipients }`. Each recipient is `{ id, name, role, branch: { id, name } }`.

Each person receives a given `key` once. Repeat the call, or retry it after an error, and only people who do not have it yet get it. The rest count as `alreadyDelivered`. A wider audience under the same key reaches only the new people. To send different text, use a new key.

```bash
curl -sS -X POST "$BACKEND_URL/integrations/claude/announcements" \
  -H "Authorization: Bearer $CLAUDE_INBOX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "key": "pr-247",
    "subject": "You now have an Inbox",
    "body": "Open Inbox in the top bar to read messages from your colleagues.",
    "audience": { "roles": ["DOCTOR", "NURSE", "RECEPTION"] },
    "dryRun": true
  }'
```

Check the recipient list, then send the same call with `"dryRun": false`.

### Transcription models

- Default is **gpt-4o-transcribe** for higher accuracy, robust multilingual and noisy audio handling.
- For faster and lighter loads, set `OPENAI_TRANSCRIBE_MODEL="gpt-4o-mini-transcribe"`.
- To use legacy Whisper, set `OPENAI_TRANSCRIBE_MODEL="whisper-1"`.

## Project setup

```bash
npm install
```

## Compile and run the project

```bash
# development
npm run start

# watch mode
npm run start:dev

# production mode
npm run start:prod
```

## Run tests

```bash
# unit tests
npm run test

# e2e tests
npm run test:e2e

# test coverage
npm run test:cov
```

## Migrations

The invoice numbering has been centralized. A new table `number_sequences` is introduced via Prisma model `NumberSequence`.

To apply the migration locally:

```bash
npm run prisma:generate
npm run prisma:migrate --name add-number-sequences
```

On production, ensure zero-downtime by applying the schema before deploying code that uses it.

## Diagnosing patient saves

The API writes one JSON `http.request_completed` event per response to stdout. It records
the request reference, route template, method, HTTP status, duration, attempt number and
outcome. Failures include a category (`invalid_request`, `unauthenticated`, `forbidden`,
`conflict`, `timeout`, `rate_limited`, etc.). DTO validation failures include declared field
and validator names; database failures include a Prisma code when available. New diagnostic
events exclude patient identifiers, clinical values, bodies, query strings, credentials and
raw exception messages/stacks. Existing database audit records remain separate.

`HTTP_LOG_LEVEL` defaults to `info` (all requests). Set `warn` for failed, aborted or slow
requests (at least two seconds), or `error` for HTTP 5xx only. Keep `info` while investigating
save problems, since successful writes help distinguish lost responses from failed writes.
Logs use the hosting platform's retention; this change does not create rotating local files.

Save errors display a `Reference` UUID. After deploying both frontend and backend, search
the backend platform logs for that reference, for example:

```sh
railway logs --service backend --environment production --lines 200 --filter 'REFERENCE_UUID'
```

The same reference is sent as `X-Request-Id` across retries; `X-Request-Attempt` distinguishes
attempts. The browser keeps its last 100 summaries in the current tab's session storage
under `clinic:request-diagnostics:v1`, including network/proxy failures that never reached
the API. These summaries contain no form data and survive reloads in that tab. Support can
copy them in browser developer tools using
`copy(sessionStorage.getItem('clinic:request-diagnostics:v1'))` (where `copy` is supported).
If storage is unavailable, browser failures still emit a JSON console warning. Browser
diagnostics are not automatically uploaded; closing the tab may discard them.

Check `validation` for rejected fields, 401 for expired login, 403 for permissions, 409 for
conflicts and 5xx/Prisma codes for server/database failures. A browser timeout or
`http.request_aborted` means the outcome is unknown: the database may already have committed.
Check the patient's record before manually repeating a create. Patient/visit/prescription
save requests time out after 30 seconds per attempt unless explicitly overridden; they do
not acquire additional mutation retries from logging. Upload/transcription/export subroutes
keep their existing timeouts. Autosave preserves rejected drafts and stops automatic
retries for deterministic 4xx errors until an edit or manual save. Version conflicts
remain blocked until the existing explicit reconciliation flow is completed.

Focused verification (synthetic data; no production database required):

```sh
npm test --workspace=backend -- --runInBand http-observability.spec.ts request-context.interceptor.spec.ts
npm test --workspace=frontend -- --runInBand api-diagnostics.test.ts api.retry.test.ts save-error-message.test.ts MedicalVisitForm.saving.test.tsx
```


### Inventory diagnostics

The global HTTP logger also covers `/inventory`, `/drugs`, and `/pharmacy` operations,
including item changes, stock adjustments/transfers, counts, purchase intake, stock commits,
and inventory workflow transitions. Route templates, request references, status, duration,
validation rules and safe database error codes are available in Railway; payloads are excluded.
Browser request summaries retain the fixed `inventory`, `pharmacy`, and `drugs` categories.

Background and manually triggered stock automation additionally writes JSON events named
`inventory.automation`. Each event includes a random `runId`, `scheduled`, `operation`,
`outcome`, and `durationMs`. The run ID matches persisted automation history. Fixed error
categories and safe HTTP/Prisma codes identify missing owners, rejected steps, nested failed
purchase-order results, settings failures and history-persistence failures. These events are
emitted independently of `HTTP_LOG_LEVEL`; diagnostic sink failures never block stock work.
A failed step and its final failed-run summary share one run ID and must not be double-counted.
A successful step followed by failed history persistence is not evidence of rollback.

The daily 12:00 Asia/Kolkata Railway monitor summarizes patient saves and inventory operations,
including request failures/slowness, retries, automation outcomes, recoveries and retrieval gaps.
It performs read-only checks; it does not run stock automation or change records to test logging.
Browser-only network failures are local diagnostics and cannot be inferred from Railway alone.
