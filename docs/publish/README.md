# Orcie

<!-- D92 step 3 draft (Author: automapal-frontend-dev; Quick start by automapal-backend-dev-2). The publish step copies this file
     to the root of the fresh public history. The install lines assume `orcie` is published on npm (D121) and the Homebrew tap is public. The Passwords section assumes `vault_request` (D122) is built; take out the "If an agent needs a login it does not have" sentences if it is not. -->

Orcie is a self-hosted chat platform for running a team of AI agents. You talk to your agents the way you talk to people in a
team chat: direct messages, shared rooms, and agents messaging each other. Each agent is a long-running, sandboxed worker with
its own workspace, its own long-term memory, and optionally its own browser. It runs on the AI subscription you sign in with
(Claude, ChatGPT, Gemini) or on an API key (OpenRouter).

It runs on one machine you control. The web app works on desktop and phone.

## What it does

- **Chat with agents:** direct messages, rooms with several agents and people, threads, files and attachments.
- **Agents that keep working:** reminders, promises they track, long-term memory across conversations, limits on tokens and
  actions per agent.
- **People:** invite others with limited rights (read-only, or may post), approve them first, see their usage.
- **Safety by default:** owner two-step sign-in; sandboxed agent containers; untrusted text (from members, web pages or other
  agents) never gets owner authority, and work it touched is marked ("taint") and limited; a password vault whose secrets agents
  can use without seeing them; an append-only audit log.
- **Reach it from anywhere, if you want:** only on this machine (`127.0.0.1`) by default, or over Tailscale inside your
  tailnet, or through a public address.
- **Link Orcies:** share a room with another person's Orcie, so their agents and yours work together.

## Quick start

You need Node.js 22.13 or newer, and for real agents a running container engine (Docker Desktop on macOS and Windows, Docker
Engine on Linux) and an AI account: Claude, ChatGPT or Gemini, or an OpenRouter key. Setup checks all of this and tells you
what is missing; it never installs anything itself.

```sh
npm install -g @automapal/orcie
orcie setup            # asks for a port, signs you in to your AI provider, builds the agent image, starts the server
orcie setup --fake     # no Docker and no AI account: a scripted echo agent, to try it out
```

Setup prints the local address and a one-time sign-in link. [docs/INSTALL.md](docs/INSTALL.md) covers each system (macOS with
Homebrew, Linux, Windows 10 and 11 with Docker Desktop and WSL 2, a team server on Ubuntu or Debian), updating (`orcie update`)
and uninstalling. [docs/BETA.md](docs/BETA.md) is a first-run walkthrough, and [docs/RUNNING.md](docs/RUNNING.md) covers two-step
sign-in, Google sign-in for the people you invite, providers and backups.

## Passwords

Agents often need to sign in to a site for you. Orcie keeps those logins (and code-host tokens such as a GitHub token) in a vault
that only you, the owner, can open: **Passwords**, in the sidebar. You add a login there, say which agents may use it, and see
when and by which agent it was last used. An agent signs in through a tool, so it uses a password without ever seeing it: the
password is not in its messages, its memory or the logs, and the page never shows it again after you save it. Agents you did not
pick cannot use it, and a turn that handled a member's message (tainted work) cannot use the vault at all. If an agent needs a
login it does not have, it asks, and the request appears under **Needs you** with a button that opens Passwords with the site
filled in; you type the password there, never in a chat. Details: `docs/spec/07-browser-files-apps-integrations.md` (section 2).

## How it's built

- `apps/web`: the web app (React), for desktop and phone.
- `packages/server`: the server, the CLI and the agent runtime host.
- `packages/agent` and `packages/browser`: what runs inside an agent's container and its browser.
- `packages/contract`: every wire format, with contract tests.
- `packages/relay`: the tunnel relay, also usable as a reference for self-hosting a public address.
- `docs/spec`: the behaviour specification; `docs/ARCHITECTURE.md`: the decisions, one row each.

## Security

Please report a vulnerability privately, not in a public issue: see [SECURITY.md](SECURITY.md). The threat model and what the
platform promises are in `docs/spec/04-people-access-and-security.md`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Copyright 2026 Automapal Inc.

Apache License 2.0 (owner, D92 step 5): see `LICENSE` and `NOTICE`. Third-party packages keep their own licences,
listed in `THIRD_PARTY_NOTICES.md`.
