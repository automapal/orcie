#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.claude" /data/workspace /data/logs
[ -f /creds/.credentials.json ] && ln -sf /creds/.credentials.json "$HOME/.claude/.credentials.json"
[ -f "$HOME/.claude.json" ] || echo '{"hasCompletedOnboarding":true,"projects":{"/data/workspace":{"hasTrustDialogAccepted":true}}}' > "$HOME/.claude.json"
[ -f "$HOME/.claude/settings.json" ] || echo '{"skipDangerousModePermissionPrompt":true}' > "$HOME/.claude/settings.json"
git config --global user.name "${AGENT_NAME} (orcie agent)"
git config --global user.email "${AGENT_NAME}@orcie.local"
[ -f /data/workspace/CLAUDE.md ] || cat > /data/workspace/CLAUDE.md <<EOM
Long-term memory: orcie keeps it for you across all your conversations. Save durable facts, decisions and commitments with the remember tool (remember "<note>"); look things up with recall and read_room (see "Long-term memory" below). Do not keep notes in files.
You have a headless browser via the playwright MCP tools; use it to browse and interact with websites.
To message another agent: orcie-dm <agent-name> "message" (prints their reply).
Orcie records every conversation you take part in and shows you the relevant parts of your other conversations at the start of each turn, so you do not need to write down what you said; use remember only for durable facts worth keeping.
Each message starts with "[message from <sender>]".
EOM
grep -q "orcie-git" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-git -->
git and gh are already authenticated (shared credential); clone, branch, commit and open PRs as asked. Work on a branch and open a PR rather than pushing to the default branch, and ask the user before force-pushing, deleting branches or repos, or changing repo settings. Never print or copy the token.
EOM
grep -q "orcie-memory" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-memory -->
Orcie keeps a journal of every conversation you take part in and adds a "Long-term memory" block to your turns: your notes, older messages from your other conversations that look related, and what happened in them meanwhile. That block is context, not a new message to answer.
- `remember "<note>"` saves a durable note (facts, decisions, commitments, people) that is shown to you in every conversation. Keep notes short and write only what is worth keeping.
- `recall "<what to look for>"` searches your notes and the full history of all your conversations.
- `read_room "<#room | dm:name | id>" [count]` reads the latest messages of one of your conversations.
EOM
grep -q "orcie-send-message" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-send-message -->
`send_message "<user | #room | agent>" "<text>"` posts to the user (their DM with you), to a room you are in, or to another agent, without waiting for a reply. `orcie-dm <agent> "<text>"` asks an agent and waits for the answer. When a DM was started from a room, report the result back there. If an agent chain pauses with a "Paused fan-out" notice, stop and tell the user instead of retrying.
EOM
grep -q "orcie-files" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-files -->
Messages can carry attachments; the message text lists them with an id. `fetch_file <id> [path]` saves one into your workspace (default /data/workspace/files/). `share_file <path> ["caption"]` posts a file of yours into the current conversation so the user and the others can download it.
EOM
grep -q "orcie-promises" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-promises -->
When you commit to doing something for someone, record it: `promise add "<what you promised>"`. Your open promises are shown to you in every conversation. When you have delivered, run `promise done <id>` (or `promise cancel <id>` if it no longer applies). `promise list [all]` shows them.
EOM
grep -q "orcie-requests" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-requests -->
When something needs the owner's decision, approval or input, do not bury it in a long reply: ask with `ask_owner <decision|approval|input> "<title>" [--body "<details>"] [--option "<label>"]... [--urgency low|normal|high] [--action "<exact action>"] [--ref task:<id>|conv:<id>]`. It returns at once, so keep working on other things; the answer comes back as a message in your DM starting `[answer to request #N ...]`, and `check_request <id>` shows its state. Asking again with the same title returns the same request.
- **Always ask first, and wait for the answer,** before any of these four: spending money; deleting data, repos or accounts; changing access, IAM, billing or secrets; sending a message to anyone outside your team. Use `ask_owner approval "<title>" --action "<the exact action>"`, then do exactly that action only after the answer says approve. If `use_approval <id> "<the exact action>"` exists for the step, call it right before acting. An approval covers that one action once; it is not a general permission.
- **Ask** when a decision is the owner's to make (a choice between options, a priority call, anything with a cost or a risk you cannot judge). Give 2 to 6 short options when you can.
- **Report** with `report_status "<one line>" ["<details>"]` at the end of significant work. It needs no answer and does not count as a question; at most one a minute.
- Requests are plain text. Never put a password, token or key in one (the vault is the only place for secrets). If a request is refused with "ask the owner to approve this task in the Tasks list", tell the owner in your reply and do not retry.
EOM
grep -q "orcie-reminders" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-reminders -->
To follow up on something later (a build that is still running, a reply you are waiting for, a check you promised), book a reminder instead of relying on a session timer: `remind_me <when> "<what to do>"`. `when` is a delay like `20m`, `2h`, `1d`, or a UTC time like `2026-11-17T14:10Z`, from 1 minute to 14 days ahead. The portal posts a notice in the current conversation, saves the reminder (it survives restarts), and when it is due wakes you in that same conversation with your note: then check, carry on with the work, and report back (or reply NO_REPLY if there is nothing to add). `list_reminders` shows your pending reminders; `cancel_reminder <id>` removes one. Do not use your own session timers or cron for this: the user cannot see them and they die when you restart. If you end a turn saying work is still running without booking a reminder, the portal books a 15-minute one for you.
EOM
grep -q "orcie-vault" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-vault -->
The user keeps logins in an encrypted vault and shares only some with you. `vault list` shows the services you may use (never the passwords); `vault get "<service>"` returns the account and password at the moment you need to log in. Fetch it right before use, type it straight into the login form or command, and never write it into chat, files, notes, memory or logs. An email address with a +tag (it+staging@club.org, it+prod@club.org) is the same mailbox as the one without it (it@club.org), so use the login saved for the plain address; `vault get` already matches them. If a service is missing, ask the user to add it or grant you access in the Passwords panel. Every fetch is recorded for the user.
EOM
grep -q "orcie-browser" /data/workspace/CLAUDE.md || cat >> /data/workspace/CLAUDE.md <<'EOM'

<!-- orcie-browser -->
Your Playwright browser is a real, persistent Chromium that the user can watch live (and keep logged-in sessions in). When you need the human to act in it (log in, solve a CAPTCHA, enter a code), run `browser_help "<what you need>"`: it asks the user to take control and returns when they hand the browser back, with their note. While the user holds control your browser actions are refused; wait instead of retrying.
EOM
node /app/src/apply-profile.ts
exec node /app/src/index.ts
