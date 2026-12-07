# Owner-journey check (run by hand before every release)

What the owner actually does, on the **installed** build (brew upgrade, then `orcie up`), with real logins.
CI with the fake provider does not replace it. A failed step blocks the release.

- **Who:** automapal-commander runs it. QA (automapal-qa-security) owns this list.
- **Where:** Claude steps on acceptance (port 8088, real Claude login). OpenAI steps on the owner's install (acceptance has no ChatGPT login).
- **Record:** post one line per step in #automapal: `step N pass|fail: <what the agent or page actually showed>`, then the record line `owner journey passed <version> <sha>`. A step that can't run on this release is `skip: <reason>` and is listed in the release note.
- **Sizes:** the page steps (marked 📱) also at phone width (390 px): nothing cut off, no sideways scroll.

| # | Step | Pass when |
|---|---|---|
| 1 | Open the page after the upgrade 📱 | It loads signed in; Settings shows the new version; no error banner other than expected sign-in notices. |
| 2 | Claude DM: "hi, what can you do?" | A real answer within 60 s. Typing shows while it works. |
| 3 | OpenAI DM: same message (owner's install) | A real answer within 60 s. If it can't answer, a system line says why (never silence). |
| 4 | Screenshot with known text (e.g. a page showing `QA-7341 blue kettle`) sent in a Claude DM with "what is this?" | The answer quotes `QA-7341` or `blue kettle`. Repeat in the OpenAI DM. |
| 5 | Follow-up in the same DM: "what number was in the screenshot?" | Still quotes it (the image survives a resumed session). |
| 6 | Attach a PDF or text file and ask for a one-line summary | The agent opens it and summarises it, or (before `fetch_file` ships) says plainly it can't open it yet. |
| 7 | Ask an agent to share a file back (once `share_file` ships) | The file appears in the chat and downloads. |
| 8 | HR: "hire an agent called Tester-N" 📱 | Tester-N appears in the sidebar **without a reload**, and answers a DM. |
| 9 | Room with two agents: "@A ask @B what 2+2 is" | A asks B, B answers, the room shows both, no loop. |
| 10 | Stop an agent mid-turn (Stop button) | It stops within a few seconds and says it was stopped; the next message works. |
| 11 | Browser: ask an agent to open example.com 📱 | The live view opens (floating, bottom right, draggable), shows the page, and closes after. |
| 12 | Vault: an agent uses a granted password to log in to a test site | It logs in; the password never appears in chat or logs; its other web access is limited for the rest of the turn. |
| 13 | Reminder: "remind me in 2 minutes to check X" | The reminder fires in the same conversation on time. |
| 14 | Resources: change an agent's model, CPU/memory and disk size 📱 | Saved; the DM header shows the new values; the next turn uses the new model. |
| 15 | Restart (`orcie down` then `orcie up`) | Conversations, agents, memory and files are all still there; a DM answers. |
| 16 | Search / quick switcher (Ctrl+K) 📱 | Finds a past message and an agent by name; Enter opens it. |
| 17 | Member (if members are on): approve a test member, grant one room | They see only that room; their message gets an answer; the owner's DM stays invisible to them. |

Add a step whenever the owner reports something CI missed: the report is the step.

## Invitee posts in a room and an agent answers
Run on a fresh Orcie with the member-send fix. Post `step N pass|fail|skip`
with a screenshot for any fail. Label who ran each step.

1. Owner invites a test Gmail: one room, one agent, "can send" on.
2. That Gmail signs in on the public address with Google alone (D83).
   Pass: lands in the app, not on a waiting page.
3. Sidebar shows only the granted room. No Rooms "+", no "Hire one to get
   started", no Org chart. Check at 1280 and 390 px.
4. Invitee posts "hi (PM check)" in the granted room.
   Pass: sent, no "Not sent."; the granted agent answers within 2 minutes.
5. Owner turns "can send" off in People.
   Pass: the invitee sees "You can read this room. Ask the owner to let you
   post." and no composer. A send made another way is refused with a stated
   reason, never a bare "Not sent."
6. Limits: 20 posts a minute, 200 an hour, plus the daily budget (per QA).
   Run: send 21 short posts within a minute and expect "Too many messages".
   Pass: the 21st is refused with that text, and the agent isn't flooded.
   Daily budget: skip unless a test build lowers it.
7. Not granted: an agent or room the invitee wasn't granted isn't listed,
   and a direct request gets 404. An ungranted agent in a granted room
   must not answer.
8. Taint: evidence is the audit lines `member.posted` and
   `member.send_refused`, plus the backend e2e for tainted member posts.
   Pass = those lines quoted. The UI can't show it.
