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

### Sending it

Send through `POST /integrations/claude/announcements` on the production backend. The request and response are described under "Announcements from Claude" in `backend/README.md`. Each person gets their own conversation, from "Claude · announcement", with replies turned off.

1. Use the key `pr-<number>`, so a repeat send delivers nothing twice.
2. Map the owner's choice to `audience`: all users is `{}`, and particular users is `roles`, `branchIds` or `userIds`.
3. Send with `"dryRun": true` first and show the owner who will get it. Send for real only after they confirm.
4. The token is `CLAUDE_INBOX_TOKEN`. In a cloud session, ask for it with `request_credential` for the backend host, never in chat. If the endpoint answers 503, the token is not set on the server yet. Tell the owner.
