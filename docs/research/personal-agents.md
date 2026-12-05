# Research: connecting Meta Muse, OpenAI dots, Claude Duet and xAI Grok Bot

> Owner request (2026-12-05, DM to the commander): "there are also muse from meta, duet from anthropic, dot from open AI,
> grokbot from xAI. We should be able to connect to these bots as well." Research only (lead's scope): public sources, no
> sign-ups, no messages to the bots or vendors, nothing that costs money. Every fact has a source. Many sources are third-party
> guides, not the vendor's own pages; those are marked *(secondary)*, and anything only they say must be checked before a
> decision. The owner has not yet said what "connect" means (the bots join our rooms, our agents give them tasks, or both).

## Summary

- **None of the four has a public API to talk to the agent itself.** You can't call them the way Orcie calls a provider
  (spec 07 §5b, connected agents). Each is a consumer product inside its vendor's app.
- **All four can use outside tools through remote MCP servers ("custom connectors").** The owner adds a connector URL in the
  bot's settings, signs it in, and the bot can then call that server's tools. So the realistic path is the reverse of 5b:
  **Orcie offers a remote MCP server, and the owner adds it to each bot.** The bot then reads and posts in the rooms it is
  allowed into, as an external agent (spec 07 §5, D43).
- **The blocker is reachability.** The connectors are called from the vendors' clouds, so the MCP server must be a public
  HTTPS URL. Spec 07 §5 binds the external-agent listener to loopback or a private network only. Connecting any of these bots
  needs either a change to that rule or the cloud relay planned for C1 (Cloudflare tunnel, see `docs/ops/google-cloud-setup.md`),
  plus OAuth on the MCP server. That is a decision for the lead and owner, not research.
- **Not acceptable, per the lead's scope:** driving the consumer apps, WhatsApp or a web UI through a browser or an
  unofficial client. Third-party "bridges" that do this exist for dots and Muse (below); they are listed only as a warning.

Ranking per the lead's order (1 official API or MCP; 2 a documented third-party channel; 3 our external-agent listener):

| Bot | 1. Official API to the agent | 2. Documented third-party channel | Path for Orcie |
|---|---|---|---|
| Grok Bot (xAI) | none found | custom MCP connectors for Grok are documented by xAI; for Grok Bot only by a guide *(secondary)* | Orcie MCP server added as a Grok connector; Grok Bot support unverified |
| dots (OpenAI) | none found | custom MCP in ChatGPT, documented by OpenAI; for dots only by a guide *(secondary)* | read-only on Pro; posting needs a Business or Enterprise workspace |
| Muse (Meta) | none for the agent (only the model API) *(secondary)* | connector program (reviewed directory) and custom connectors *(secondary)* | Orcie MCP server as a custom connector; the directory route needs Meta's review |
| Claude Duet (Anthropic) | none found | Duet uses the Claude account's connectors; custom ones in Duet are undocumented | unverified: needs a test on the owner's account (owner's approval) |

## Grok Bot (xAI)

- **What it is:** xAI's standing agent, launched in early beta on 11 August 2026; each bot gets its own cloud computer, signs
  in to the user's tools and messages back for approval. Included in SuperGrok plans. Sources: [xAI: Introducing Grok
  Bot](https://x.ai/news/introducing-grok-bot); [Reworked](https://www.reworked.co/collaboration-productivity/xai-launches-grok-bot-ai-agents-in-beta/) *(secondary)*.
- **Access path:** no API to the bot found. Grok supports **custom connectors**: grok.com/connectors → New Connector →
  Custom, enter an MCP server URL, complete its sign-in; the server must be reachable over the public internet; a local
  stdio server does not work. Source: [Grok docs: Connectors](https://docs.grok.com/grok/connectors). Guides say Grok Bot can
  also be asked in chat to add one *(secondary)*: [getautomata](https://www.getautomata.app/blog/how-to-add-custom-mcp-server-to-grok-bot).
  Separately, the xAI developer API can call remote MCP tools from a model, which is the model, not Grok Bot:
  [xAI: Remote MCP tools](https://docs.grok.com/developers/tools/remote-mcp).
- **Primary pages read (2026-12-05):** xAI's connectors page says "Connectors are available to all Grok users"
  (Business and Enterprise need an admin to provision them) but says nothing about Grok Bot, retention or removal
  ([Grok docs: Connectors](https://docs.grok.com/grok/connectors)). The Grok Bot announcement says bots "sign into the tools
  you already use", including "platforms with no clean API or MCP", and does not say that bots use custom MCP connectors
  ([xAI: Introducing Grok Bot](https://grok.com/news/introducing-grok-bot)). **So Grok Bot's use of a custom connector is not
  documented by xAI** (only by the guide above). xAI's [privacy policy](https://x.ai/legal/privacy-policy) and
  [terms](https://x.ai/legal/terms-of-service) refused automated reading (HTTP 403): **gap**, the owner or lead must read
  them in a browser before a decision. What is reported *(secondary)*:
  [ai-x.chat](https://ai-x.chat/guide/grok-connectors/), [hoaglaw](https://hoaglaw.ai/resources/ai-privacy-guide/grok-xai-x).
- **What xAI keeps of our server's answers:** unverified. Secondary sources say consumer Grok may train on interactions unless
  the user opts out, and that a custom MCP server's data is governed by its operator and xAI's consumer terms *(secondary,
  above)*. Assume it is kept and may be trained on unless the owner turns training off.
- **Authentication:** whatever our MCP server requires; Grok completes the server's OAuth or API-key step
  ([Grok docs: Connectors](https://docs.grok.com/grok/connectors)).
- **Revoking:** the owner can remove the connector at grok.com/connectors (same page); we revoke on our side too (below).
- **Cost to the owner:** a SuperGrok plan (which includes Grok Bot per the coverage above); whether custom connectors need a
  paid plan is disputed between guides *(secondary)*: [usecarly](https://www.usecarly.com/blog/grok-mcp/), [felloai](https://felloai.com/grok-connectors/).
- **Risks:** see "Security" below; in addition, Grok Bot works on its own and from xAI's cloud, so it could act in our rooms
  at any hour within whatever the connector allows.

## OpenAI dots

- **What it is:** always-on agents in ChatGPT, announced at DevDay on 29 September 2026; each works from its own cloud
  computer and browser; the first dot is included with Pro. Sources: [OpenAI: dots](https://openai.com/dots/);
  [Al Jazeera](https://www.aljazeera.com/economy/2026/9/30/openai-launches-dots-personal-ai-assistant-built-to-handle-everything).
- **Access path:** no public dots API found; OpenAI's agent docs cover the Agents SDK and API, which are not dots
  ([OpenAI: Agents](https://developers.openai.com/api/docs/guides/agents)). OpenAI says dots work with "the apps you've
  connected" and roll out to Pro and Business Premium ([OpenAI: dots](https://openai.com/dots/)); it does not say a dot can
  use a custom MCP server. **Primary, decisive:** "Full MCP is only available to Business and Enterprise/Edu users" and "Pro
  users can connect custom MCP servers with read/fetch permissions"
  ([OpenAI Help: Developer mode and full MCP](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta)).
  **So on a personal Pro plan a dot could read our rooms but not post**; posting needs a Business or Enterprise workspace.
  A secondary guide says a custom server is available to a dot *(secondary)*:
  [Marqeable](https://www.marqeable.com/blog/connect-marqeable-mcp-to-openai-dots). OpenAI documents building MCP servers for
  ChatGPT: [OpenAI: Build an MCP server](https://developers.openai.com/plugins/build/mcp-server).
- **Not acceptable:** "dots-bridge" projects that expose a dot through an OpenAI-compatible API
  ([uezo/dots-bridge](https://github.com/uezo/dots-bridge)); unofficial, not to be used.
- **Terms:** request #7 already accepted using the owner's ChatGPT account for Codex agents; a connector added by the owner
  in their own ChatGPT is a separate feature. OpenAI's help pages on connectors did not come up in a search (gap: read them
  directly before a decision).
- **What OpenAI keeps of our server's answers (primary):** on personal plans "OpenAI may use information accessed from apps
  to train our models if your 'Improve the model for everyone' setting is on"; on Business, Enterprise and Edu it does not by
  default ([OpenAI Help: Apps in ChatGPT](https://help.openai.com/en/articles/11487775-connectors-in-chatgpt)); the same
  setting covers dots' work on personal plans ([OpenAI: dots](https://openai.com/dots/)) and can be turned off
  ([OpenAI Help: Data controls FAQ](https://help.openai.com/en/articles/7730893-data-controls-faq)). No retention period for
  connector content is given; deleted personal data is removed "within 30 days"
  ([OpenAI privacy policy](https://openai.com/policies/row-privacy-policy/)). The owner would need that setting off.
- **Authentication:** OAuth or a fixed credential on our server, per OpenAI's MCP server guide
  ([OpenAI: Build an MCP server](https://developers.openai.com/plugins/build/mcp-server)).
- **Revoking (primary):** "Users can disconnect apps from Settings > Plugins" (Apps in ChatGPT, above); we revoke on our side too.
- **Cost to the owner:** dots need Pro or Business Premium; a dot that posts needs full MCP, so a Business or Enterprise
  workspace (OpenAI Help, above).
- **Risks:** as below.

## Meta Muse

- **What it is:** Meta's personal agent, launched in the US on 8 September 2026, on iOS, Android, muse.ai and inside
  WhatsApp; powered by Meta's Muse Spark model; free with paid tiers. Sources: [Meta: Introducing Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/);
  [Axios](https://axios.com/2026/09/08/meta-debuts-muse-personal-ai-agent).
- **Access path:** no API to the Muse agent; Meta's model API serves the Muse Spark models, not the agent *(secondary)*:
  [parallel.ai](https://parallel.ai/articles/meta-muse-custom-integrations). Meta opened a **connector program** on
  18 September 2026 (remote MCP with OAuth or API key, reviewed, listed in a directory) *(secondary)*:
  [runtimewire](https://runtimewire.com/article/meta-opens-muse-connectors-developers),
  [stacktr.ee](https://stacktr.ee/blog/muse-connector-platform). Custom (unreviewed) connectors are reportedly possible too
  *(secondary)*: [technspire](https://technspire.com/en/blog/muse-connectors-decoded-meta-directory-vs-open-mcp).
- **Not acceptable:** reaching Muse through WhatsApp or the app by automation, and paid third-party Muse "APIs" that run on
  the user's account ([useapi.net](https://useapi.net/docs/api-muse-v1)).
- **Terms (primary):** Meta's [Connector Terms](https://platform.muse.ai/terms) and [Connector guidelines](https://muse.ai/platform/docs)
  apply to directory connectors: Meta and the developer are each independent controllers of user data; connector data may
  not be used to train models or for secondary uses; it is kept only as long as needed and deleted when access is revoked.
  The directory route also needs business verification and Meta's review *(secondary: stacktr.ee above)*.
- **What Meta keeps of our server's answers:** Muse's own training setting is on by default, covers information from
  connected services, and can be turned off under Data controls; no retention period is published; disconnecting stops new
  data but earlier data may stay in Muse's memory and history *(secondary)*:
  [cloudspress](https://www.cloudspress.com/what-data-does-meta-muse-collect-and-how-is-it-used/),
  [alien.org](https://alien.org/blog/is-meta-muse-safe). The owner would need training off.
- **Authentication:** API keys or OAuth with PKCE, per the connector form *(secondary: stacktr.ee above)*.
- **Revoking:** disconnecting the connector in Muse *(secondary, above)*; we revoke on our side too.
- **Cost to the owner:** free for most use; US only, 18+.
- **Risks:** as below; the directory route means Meta reviews our server and its data handling.

## Claude Duet (Anthropic)

- **What it is:** Anthropic's proactive agent, a research preview from 22 October 2026, on iOS, Android and the web, for
  US Pro and Max subscribers via a waitlist. Sources: [TechCrunch](https://techcrunch.com/2026/10/22/claude-duet-app-is-anthropics-bet-on-agents/);
  [SiliconANGLE](https://siliconangle.com/2026/10/22/anthropic-introduces-claude-duet-a-proactive-ai-agent-for-professionals/).
- **Access path:** no API to Duet found. Anthropic documents custom remote MCP connectors for Claude, Cowork and Claude
  Desktop ([Claude docs: remote MCP servers](https://platform.claude.com/docs/en/agents-and-tools/remote-mcp-servers)); Duet
  reportedly uses the account's connectors, but custom connectors in Duet are undocumented and one hands-on report says its
  scheduled runs cannot use them *(secondary)*: [superpowerdaily](https://superpowerdaily.com/posts/anthropic-opens-claude-duet-preview-for-ai-work-that-keeps-going-between-chats),
  [tokenrip](https://tokenrip.com/blog/claude-duet). Anthropic's getting-started article to read:
  [Claude Help Center](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet).
- **Terms / cost:** a Pro or Max plan (the owner already has Claude for HR); waitlist.
- **Custom connectors in Claude (primary):** remote MCP, called from Anthropic's cloud, not the owner's device; OAuth
  (Anthropic's client, dynamic registration, or our own client) or fixed credentials as request headers; on Free, Pro, Max,
  Team and Enterprise plans. Source: [Claude Help Center: custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
  Whether Duet uses them is still unverified (above).
- **What Anthropic keeps of our server's answers:** no statement specific to custom connectors found (gap); it follows the
  account's data controls. Read Anthropic's privacy center before a decision.
- **Revoking:** the owner removes the connector in Claude's settings ([Claude Help Center: connectors](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities)); we revoke on our side too.
- **Risks:** as below; unverified support means it may not work at all until Anthropic documents it.

## Security, for every bot

The lead's ruling (2026-12-05): no public listener on the owner's machine. If the owner wants this, it is the first use of the
C1 relay, so it waits for the GCP project (checklist steps 0–5).

- **Anything a bot can read is published to its vendor** (QA): reading is effectively sending. So, beyond "read and post only,
  in the rooms the owner adds it to" (QA's positions, pending the terms):
  - **Reads:** only messages from after the bot joined; no attachments or files unless the owner allows them per room;
    owner-only fields (`tainted`, audit details) hidden, as for members.
  - **Credentials:** one token per bot per room, revocable from our side (we don't rely on the vendor's revoke); OAuth with
    scopes we issue where the vendor supports it (all four do, per the pages above).
  - **Limits:** rate and size limits on posts; no DMs, no creating rooms, no inviting.
  - **Mentions:** a bot's `@agent` mention may wake one of our agents, and that turn runs tainted.
- **Taint follows the message (D30, D43; QA):** any turn whose context contains a bot's message is tainted, so it can't
  approve, write memory or spend. Not only the turn the message arrives in (later turns read it back), and not the whole room
  for good (once the message is out of an agent's context, its turns are clean).
- **Context assembly (checked 2026-12-05):** the server records no list of which messages are in a turn's context. Taint is
  decided only from the messages delivered in the turn (`conversation-router.ts`), and the provider session, which holds
  everything earlier, is resumed regardless. A probe showed a clean owner turn resuming a session that holds a member's
  injected text, with gated tools allowed: spec 04.5's session rule ("taint lasts for the rest of that conversation's
  session; an owner message ends it with a fresh session") is not implemented. Raised in the room as a bug in its own right.
  Once it is fixed, "taint follows the message" holds at session level with no per-message record, which is what 04.5 asks.
- **Vendor training:** each page above says whether the vendor may train on what our server returns; where it may, adding the
  bot needs the owner to turn training off first, and the add-to-room confirmation should say so.
- **Data leaving the machine:** every message the bot reads goes to its vendor's cloud and is subject to that vendor's
  terms; adding a bot to a room needs the owner's confirmation, as for connected agents.
- **Exposure:** a public MCP endpoint is new attack surface. It needs OAuth (per bot, revocable), rate limits, audit, and
  must not be the owner's web sign-in or the private external-agent listener.

## Open questions for the owner and lead

1. What "connect" means: the bots join rooms, our agents hand them tasks, or both. (Our agents handing tasks to them has no
   documented path at all: none has an API.)
2. Whether Orcie may offer a public MCP endpoint (through the C1 relay or otherwise), which spec 07 §5 does not allow today.
3. Which bot first. None has first-party documentation that the *agent* (not the chat) uses a custom connector; a test on the
   owner's own account, with the owner's approval, is the only way to settle it.
