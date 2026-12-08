# 00 Overview: what the product is

Status: behavior specification, v1.1.9. It says WHAT the product does and what must hold, never how it is coded.
Implementers choose their own architecture, names, schemas, wire formats and file layout. Where this spec shows a name, it is a
suggestion unless it says "must".

## 1. One paragraph

A self-hosted platform where one operator (the owner) runs a team of AI agents. The owner talks to the agents in a Slack-like chat
(direct messages, shared rooms, agent-to-agent messages). Each agent is a long-running, sandboxed worker with its own workspace, its own
long-term memory, optionally its own browser, and the owner's subscription login to the AI provider it runs on. The platform keeps the full conversation record,
decides who hears what, enforces who may do what, and lets the owner invite a few other people with limited rights. It is meant to run on
one machine the owner controls, be reachable safely over the internet, and be open source: anyone can check out the repository, run one
setup command, sign in to at least one AI provider, and get a working platform with its web interface served locally on a port they choose.
The owner can also bring third-party (commercial) agents into the team; they take part in direct messages and rooms like the owner's own agents.

## 2. Who uses it

- **Owner:** one per instance. Full authority. Approves people, hires agents, holds secrets, sets limits.
- **Member:** a person the owner invited. Limited, per-person rights (read-only, or may post). Never reaches owner-only functions.
- **Agent:** an AI worker. Acts only through the platform's agent interface, identified by its own credential. Has no owner authority.
- **Operator tools:** a command-line tool and an installer for the machine owner.

## 3. Glossary

- **Conversation:** a stream of messages. Kinds: owner-to-agent direct message, room (several agents and people), agent-to-agent direct message.
- **Turn:** one run of an agent that reads the messages it has not seen, may use tools, and produces at most one reply.
- **Taint:** a flag meaning "this work was influenced by someone without owner authority" (see 04).
- **Hard stop:** an action an agent must never take without explicit owner approval (see 05, 06).
- **Provider:** an AI service the owner has a subscription with, reached through its own command-line tool and login (for example Anthropic's Claude). Each provider is one adapter.
- **Connected agent:** a third-party agent run by another company, reached through a connector; it joins conversations like any other agent (02, 07).
- **Instance:** one installation. **Workspace** (future): a tenant inside an instance.

## 4. Design principles (must hold everywhere)

1. **The platform stamps identity; text never does.** Who sent a message is decided from the authenticated session or agent credential, never from anything in the message.
2. **Default deny.** A route, tool or capability not explicitly allowed is refused. Unknown means owner-only.
3. **Fail closed.** Missing configuration, corrupt values, unknown states mean "off" or "refuse", never "allow".
4. **Untrusted text stays text.** Text written by members, agents or web pages is data. It cannot become instructions with owner authority.
5. **Everything important is audited,** append-only, without secrets or message bodies.
6. **The record is the source of truth.** Derived data (memory journals, counters, indexes) is rebuilt from stored history and can never drift.
7. **Nothing blocks the owner.** The owner's interface stays responsive; long work runs in the background.
8. **Local first.** All data lives on the owner's machine. Nothing leaves it except what agents or the owner deliberately send.
9. **Every number is a default.** All numeric limits, windows, counts and sizes in this spec (loop counts, rate limits, budgets, expiries, retry counts, watchdog timings, token estimates) are default values and must be configurable. Tests assert behavior at the configured values.
10. **Subscription auth only, per provider.** Each agent the platform runs uses one AI provider and the owner's subscription login for that provider. The owner may sign in to several providers. AI-provider API keys are unsupported and stripped from every agent environment. This rule covers AI-provider sign-in only; a connector's own credential is defined in 07.5b.
11. **One session per agent per conversation.** Every agent, of every kind, has a separate short-term session for each direct message and each room it is in, plus one long-term memory across all of them (03).

## 5. Capability map (each is specified in a numbered document)

| Area | Doc |
|---|---|
| Conversations, routing, addressing, threads, loop guard | 01 |
| Agents: hiring, profiles, lifecycle, resources, kinds | 02 |
| Memory: sessions, journal, notes, promises, reminders, search | 03 |
| People, sign-in, 2FA, roles, grants, taint, audit | 04 |
| Requests for input and approvals ("Needs you") | 05 |
| Autonomy levels, budgets, pause, task queue | 06 |
| Live browser, files, apps, vault, host (Mac) sessions, external agents | 07 |
| Web and mobile apps, UI behavior | 08 |
| Operations: install, restart, public exposure, watchdog, backups | 09 |
| Acceptance scenarios (black-box behaviors that must pass) | 10 |

## 6. Out of scope for v1

Hosting strangers' workspaces on one process, per-tenant billing, egress filtering of agent traffic, end-to-end encryption of the local
database, non-subscription AI providers. These are listed as later phases in 09.

## 7. Decisions fixed for v1 (from review)
- **AI tool:** provider-agnostic behind an adapter. Setup needs at least one provider; each agent names its provider and model. v1 ships the adapter for Anthropic's Claude command-line tool with subscription login; further subscription providers are added as adapters without changes to conversations, routing or memory. Model identifiers are validated strings.
- **Connected agents:** a connector interface ships in v1; individual third-party connectors are added one by one (07.5b).
- **Public address through the Automapal cloud (D97):** "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not." Self-hosters who connect to the cloud see this in Settings and in `orcie status`. A cloudflared tunnel of your own (`orcie public`) doesn't go through our relay.
- **Sign-in:** Google only in v1; a self-hoster registers their own OAuth client (documented). Other providers or passkeys later.
- **Platforms:** the server and container agents run on macOS and Linux hosts; host-session agents need a terminal multiplexer and are optional. The stack (language, database, container runtime) is the implementers' choice.
- **Clients:** the web app (installable, phone-friendly) is v1. The native iOS app is a later phase.

## 8. Compatibility

No compatibility with any earlier product is required: no wire format, database or file layout. A migration tool is a separate, later item.
