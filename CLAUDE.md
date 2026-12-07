# CLAUDE.md

Standing instructions for Claude in this repository. They apply in every session, cloud or local.

## After every merge into `main`, ask about an inbox update

Every time a change lands on `main`, ask the owner whether to send an update about it through the in-app inbox. That includes:

- you merged a pull request,
- the owner says they merged one,
- a PR activity event says a PR was merged,
- you notice new merge commits on `origin/main`.

Ask before going on to anything else, and ask once per merge. Use AskUserQuestion with these choices:

1. **All users**: send the update to everyone.
2. **Particular users**: ask which users, roles or branches should get it.
3. **No update**: skip this merge.

Along with the question, offer a short draft of the message. Write it for clinic staff, not developers: what changed for them and what they need to do, if anything. Leave out PR numbers, file names and other code details. The owner may edit the draft before it goes out.

Send nothing until the owner chooses who gets it. If they say no, drop it and don't ask about that merge again.

The in-app inbox (`/dashboard/inbox`) carries an update in two ways:

- **All users** and **Particular users** go out as an announcement that Claude sends itself. See "Sending an announcement" below.
- The staff member who filed a report that the merge fixes gets an automatic note from the merged PR's body. See "How to post a staff update in a report thread".

If the announcement route can't be used, a staff member can send the update as a group message instead: **New message**, then pick recipients from the active staff of their own branch, by name, by search, or with the "Select all <role>s" buttons. One message takes up to 50 recipients, so each branch sends its own and a large audience takes more than one message. In that case give the owner the final text and say whom to pick. `backend/src/modules/notifications` sends email and WhatsApp if the owner wants it sent outside the app.

## Sending an announcement

Send through `POST /integrations/claude/announcements` on the production backend. The request and response are described under "Announcements from Claude" in `backend/README.md`. Each person gets their own conversation, from "Claude · announcement", with replies turned off.

1. Use the key `pr-<number>`, so a repeat send delivers nothing twice.
2. Map the owner's choice to `audience`: all users is `{}`, and particular users is `roles`, `branchIds` or `userIds`.
3. Send with `"dryRun": true` first and show the owner who will get it.
4. After the owner confirms, send to exactly the people the dry run listed: set `audience` to `{ "userIds": [...] }` with the ids from the dry run. Staff can change between the preview and the send, and a filter would pick up the change. Above 200 recipients, which is the most `userIds` takes, send with the same filter and check that `recipientCount` matches the dry run.
5. The token is `CLAUDE_INBOX_TOKEN`. In a cloud session, ask for it with `request_credential` for the backend host, never in chat. If the endpoint answers 503, the token is not set on the server yet. Tell the owner.

## How to post a staff update in a report thread

Staff file reports from the app. Each report opens a GitHub issue and an inbox thread for the reporter, labelled "GitHub issue #N". Claude posts in that thread through the merged PR's body. To do it:

1. Link the issue with a closing keyword in the PR body: `Fixes #N`, `Closes #N` or `Resolves #N`. `Refs #N` sends nothing. Use the number shown on the report thread. Write `owner/repo#N` only if the issue lives in a repo other than this one (`GITHUB_ISSUES_REPO`).
2. Put the message under a `## For staff` heading in the PR body. Everything from that heading up to the next `##` heading becomes the message, at most 1,000 characters. Without the section, the reporter gets the default: "The fix for your report is now live. Reload the app to get it."
3. Merge. The deploy note is not posted at merge time. When the next deploy starts, `DeployNoticesService` (`backend/src/modules/deploy-notices`) lists the PRs merged since the previous deploy, reads each body, and posts the note as "Claude · fix deployed" in each linked report thread. Each issue and PR pair posts once.

The body is read when the deploy starts. Editing it after merge still works until then. The first deploy only records a starting point and posts nothing. Nothing posts without a GitHub token (`GITHUB_ISSUES_TOKEN`) or the deployed commit (`DEPLOY_COMMIT_SHA` or `RAILWAY_GIT_COMMIT_SHA`).

Example: PR #307 said `Fixes #303` and had no `## For staff`, so the reporter of #303 got the default note. PR #306 said `Refs #303` and posted nothing.

Separately, the GitHub webhook (`backend/src/modules/issue-reports/github-webhook.event.ts`) posts in the same thread when the issue closes or reopens: "Marked as resolved on GitHub.", "Closed on GitHub as not planned." or "Reopened on GitHub." A closing keyword closes the issue at merge, so the reporter sees "Marked as resolved on GitHub." at merge and the deploy note after the next deploy. Changes made by a bot post nothing.
