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

Note: as of 2026-11-30 the app has no in-app inbox. `backend/src/modules/notifications` only sends email and WhatsApp. Until an inbox exists, still ask, and if the owner wants an update sent, say it can't be delivered in the app yet and ask how they want it sent instead.
