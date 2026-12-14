# Spike: an agent on a member's own AI sign-in (plan Phase 2 item 5)

Author: automapal-backend-dev. Status: options for the owner to pick a default. Nothing is built.

The question: can an agent run its turns on a **member's** own Claude or ChatGPT sign-in, instead of the owner's?
Short answer: technically yes, with little new machinery. The open questions are whose data reaches whose account, and who
may spend the member's plan. Those are the owner's call.

## How sign-ins work today

- **One sign-in per provider, for the whole Orcie.** The server keeps it in the credential store
  (`<data>/credentials/<workspace>/provider/<id>`, one file each, mode 600, folders 700). It is the owner's Claude token
  (pasted, or from `orcie provider signin claude`), ChatGPT sign-in (device code), Gemini (Google) or OpenRouter key.
- **It never enters an agent's container (D46).** The container's model calls go through the server's model tunnel
  (`model-proxy.ts`), which checks each call (body keys, betas, model, tools) and adds the real credential upstream. Host
  agents (D114) use the same tunnel with a per-session key.
- So the credential is chosen in one place: the provider's `credential()` callback, today
  `credentials.get("provider", <id>)`.

## What a member sign-in would need

1. **Storage:** a new credential kind, e.g. `person-provider`, keyed `<provider>:<personId>`. Same files and modes, and it is
   removed when the person is removed or leaves. The member's token is never shown back, not even to the owner.
2. **Sign-in flow, from the member's own session:**
   - ChatGPT: the existing device-code flow works from any browser.
   - Gemini: the existing Google flow, with the callback on the member's address.
   - Claude: only a pasted token (`claude setup-token` on the member's own machine), since the CLI login runs on the Mac.
3. **Binding:** each agent records whose sign-in it uses (`credentialOwner: "owner" | personId`), set at hire and fixed
   afterwards, like the provider (P0). The tunnel's `credential()` reads it per agent. A missing member sign-in fails the turn
   with a notice. It never falls back to the owner's sign-in, or the reverse.
4. **Usage (D120):** those turns show as "on <member>'s own account", with no cost to the owner.

## The questions for the owner

### Who can trigger turns on a member's sign-in

Every turn spends the plan it runs on. Today an agent wakes for the owner, for members in its DMs and rooms, for reminders,
for other agents (chains) and for guests in shared rooms (C4).

### Whose data goes to whose account

A turn's prompt carries the agent's notes, room history and its owner-given brief. On a member's sign-in, all of that is sent
under the member's provider account, and so may be visible in that account's history and data controls. It also falls under
that provider's terms for the member.

### Vault and taint

- **The vault:** a member-bound agent should get no vault grants. Otherwise the owner's secrets would flow through calls billed
  to, and logged under, someone else's account. The D69 lockdown still applies regardless.
- **Taint:** unchanged. A member's lines already taint the turn (D30), and the credential choice changes no trust rule.
- **What the member must trust:** the server holds the member's token. Owners and co-owners operate that machine and could read
  the file. The member has to accept that, and the UI must say so when they sign in.

### Provider terms

Consumer plans (Claude Pro/Max, ChatGPT Plus) are meant for the subscriber's own use. Letting other people's messages spend a
member's plan may conflict with those terms. That is for the owner (and the member) to judge. Orcie should at least keep such
an agent to that member's own use by default.

## Options

| | Who may wake the agent | Data on the member's account | Effort |
|---|---|---|---|
| **A. Off** (today) | n/a: every agent uses the owner's sign-in | none | none |
| **B. Personal agent** | only that member: their DM with it, and rooms where they are the only person. Never reminders set by others, chains started by others, guests or shared rooms (D119 forced on) | only what that member and the agent's own notes put in, provided the read limits below hold | small to medium: credential kind, per-agent binding, a wake rule like host agents' `ownerWakesOnly` with the member in the owner's place, and the read limits |
| **C. Member-funded agent** | anyone who can reach it, like any agent | everything the agent sees, including other people's messages and the owner's rooms | small code, large consent question |
| **D. Bring-your-own per turn** | anyone; each turn runs on the sign-in of the person it counts to (D120 payer), else the owner's | each person's own turns only | larger: per-turn credential choice, and an agent's session history spans several accounts |

**What B must also limit (QA on 0e56303b):**
- **What it can read, not only who can wake it.** The agent is in no conversation but the member's own: no other rooms, and it
  can't be added to one. Its tools reach only those conversations: `read_room`, `recall` and `send_message` to anything else,
  and messages to other agents, are refused. Otherwise the owner's rooms reach the member's account through the tools.
- **The member's DM with it is visible to the owners**, as every conversation is today. The sign-in screen says so, beside
  "the server holds your token".
- **No rebinding.** Removing the member lays the agent off, and its sign-in is deleted. It is never moved to the owner's
  sign-in, which would send the member's history to the owner's account (and the reverse).

**Recommendation: B as the default, with A until the owner chooses.** B keeps a member's plan to the member's own use and keeps
the owner's data off it except what the member already sees. It also reuses rules that already exist (the host-agent wake
rule and D119). C and D need the owner's explicit choice, and D also needs a ruling on sessions that mix accounts.

## If B is chosen: tests to write first

- A turn of a member-bound agent sends the member's credential upstream, never the owner's. A missing member sign-in refuses
  the turn, with no fallback.
- The owner's message, another member's, a reminder set by someone else, an agent chain started by someone else and a guest
  line each wake nothing.
- Vault grants to a member-bound agent are refused. Adding it to a room the member isn't the only person in is refused.
  Its `read_room`, `recall` and `send_message` reach only the member's conversations, and agent-to-agent messages are refused.
- Removing the member deletes their sign-in and lays the agent off; nothing rebinds it.
- The member's token is in no API answer, log, audit line or usage row.
