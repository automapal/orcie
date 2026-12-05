# 08 Clients: web app and mobile app

## 1. Web app (single-page, works on phones, installable)
- **Unread:** agent-to-agent chats are listed in their own "Agent chats" section and are not part of the owner's unread total.
- **Layout:** Slack-like. Sidebar with rooms, agents (with status and kind tags), agent-to-agent DMs, a search box (Cmd/Ctrl+K), unread badges, a pulsing dot for browsing agents; main pane with header (title, members, chips) and message list; composer with attachments for the owner.
- **URLs:** every conversation has an address (direct message, room, agent pair); reload, bookmarks, new tabs, Back and Forward work; an unknown conversation falls back with a notice; a message number in the address scrolls to and highlights it. The page title carries unread count and conversation.
- **Messages:** author chips with the stamped role, timestamps, collapsed work log with tool calls, markdown rendering (never raw HTML), file attachments, reply threads in a side panel (a failed refresh keeps the panel open with an error notice, and no reply the user sent is ever lost), typing indicators, "paused fan-out" notices.
- **Live updates:** a push stream filtered per viewer, with recheck of the session every few seconds.
- **Agent hiring wizard,** Manage panel (profile, restart, model, resources, apps, lay off), People and access (users, approve, disable, read-only, can-send, grants, sessions with revoke, audit viewer), Needs you inbox (05), tasks view (06), autonomy/budget/pause controls, vault manager.
- **Live browser view** inline and pop-out (07).
- **Safe rendering:** all user and agent text rendered as text or sanitized markdown; no inline scripts; strict content policy; every interpolated value audited for unsafe HTML.

## 1.1 Message list and composer (F2)

Sources: the owner's direction (a Slack-like client that shows conversation and agent status) and this spec; written by automapal-lead.

**Grouping.** Messages from the same author that follow each other within 5 minutes on the same local day form a group. Only the first message of a group shows the author chip, role and time; the others show their time on hover or focus. A different author, a system notice, a day change or a gap over 5 minutes starts a new group.

**Day dividers.** A divider sits before the first message of each local day: "Today", "Yesterday", or the date (weekday and date in the current year, with the year otherwise), in the viewer's time zone.

**New-message marker.** When a conversation opens with unread messages, a "New" line sits before the first one the viewer has not read. It is never placed before the viewer's own messages. It stays put while the conversation is open and is gone the next time it is opened.

**Scrolling.**
- On open: scroll to the "New" line if there is one, otherwise to the newest message. A message number in the address wins over both (section 1).
- Following: while the view is at the bottom (within about one line), new messages keep it at the bottom.
- Reading back: when the viewer has scrolled up, new messages never move the view. A "Jump to latest" button appears with the count of messages that arrived meanwhile; it scrolls to the newest message and resets the count.
- Older history loads when the viewer reaches the top, without moving what is on screen.

**Row actions.** On hover or focus (a long press on phones) each message offers "Reply in thread", "Copy text" and "Copy link" (the message's address, section 1). Actions are buttons reachable by keyboard.

**Composer.**
- Desktop: Enter sends, Shift+Enter adds a line. Phone: Enter adds a line, the Send button sends.
- Text that is empty or only spaces is not sent. At the server's message length limit the composer shows how much is left and does not send past it.
- Each conversation keeps its own unsent draft while the page is open; switching conversations never loses it.
- Typing @ opens a list of the conversation's members, filtered as the name is typed. Up and Down move, Enter or Tab picks, Escape closes. Picking inserts the member's name followed by a space.
- Sending: the message shows at once as "sending"; on success it becomes a normal message; on failure it stays in place marked "not sent" with Retry and Delete. A message the owner wrote is never dropped silently (section 1).
- The thread panel uses the same composer, with the same rules.

**Accessibility.** The list is a live log region that announces new messages politely; the "Jump to latest" button and the "New" line are announced; every action works by keyboard.

## 1.2 Test ids (contract for tests)

The web app keeps these `data-testid` values stable; acceptance and browser tests rely on them. Any other id is free to change.
- Messages: `message-list`, `message`, `new-divider`, `jump-latest`, `copy-text`, `copy-link`.
- Composer and threads: `composer-input`, `composer-send`, `mention-list`, `mention-option`, `thread-panel`, `thread-reply`, `thread-parent`, `open-thread`, `thread-close`, `thread-composer-input`, `thread-composer-send`.
- Working and status: `conversation-status`, `activity-row`, `activity-call`, `stop`, `sidebar-footer`, `status-dot`, `member-stack`.
- Sidebar and sign-in: `conversation-list`, `conversation-item`, `signed-out`, `new-agent`.
- Profile and members: `edit-profile`, `profile-role`, `profile-form`, `profile-save`, `agent-role`, `member-row`, `member-profile`, `agent-name`, `form-error`, `profile-description`, `profile-description-count`, `profile-instructions`, `profile-instructions-count`, `profile-role-count` (each count shows from 80% of its limit), `profile-instructions-section` (standing instructions, folded away unless they have text), `profile-save-why`.
- Org chart (U3): `open-org`, `org-chart`, `org-you`, `org-node`, `org-sub`, `org-edit`, `org-form`, `org-team`, `org-manager`, `org-responsibilities`, `org-save`, `org-cancel`, `org-error`.
- Get started (U12): `get-started`, `gs-step`, `gs-progress`, `gs-twofa`, `gs-hire`, `gs-room`, `gs-message`, `gs-org`.
- Agent menu (U4): `agent-menu`, `menu-profile`, `menu-restart`, `menu-layoff`, `agent-menu-note`, `layoff-dialog`, `layoff-confirm`, `layoff-archive`, `layoff-submit`, `layoff-cancel`, `layoff-error`, `flash`.
- Audit log (U11): `open-audit`, `audit-page`, `audit-filter`, `audit-row`, `audit-more`, `audit-error`, `audit-empty`, `audit-conversation`.
- Reminders and promises (U7): `open-reminders`, `menu-reminders`, `reminders-page`, `plans-agent`, `plans-all`, `plans-error`, `promise-row`, `reminder-row`, `reminder-cancel`, `reminder-cancel-confirm`, `reminder-cancel-keep`, `promises-empty`, `reminders-empty`, `overdue-count`.
- Pause all and autonomy (U8): `pause-all`, `paused-tag`, `pause-banner`, `resume-all`, `pause-error`, `autonomy-off`, `autonomy-supervised`, `autonomy-autonomous`.
- Tool calls (U11 activity): `audit-tab-changes`, `audit-tab-calls`, `activity-feed`, `activity-agent`, `activity-row`, `activity-state`, `activity-conversation`, `activity-more`, `activity-error`, `activity-empty`.
- Sidebar (L1): `hire-top` (the + Hire button at the top). Every page is a named row (icon and text, no hover needed) in the `Pages` list under the search box: `open-home` (hidden on a phone, where the sidebar is home), `open-needs`, `open-reminders`, `open-org`, `open-people`, `open-audit`, `open-settings`, and `twofa-setup` while two-factor is off. An empty section says what goes in it: `section-rooms-empty`, `section-direct-empty`, `section-agent-chats-empty`. Signed out: `signin-copy` copies the sign-in command.
- Headers (L2): `header-restart`, `agent-model`, `reply-seg-parallel`, `reply-seg-sequential` (the reply-mode choice shows only in a room that is already sequential: spec 01.4 keeps rooms parallel, so the sequential mode is hidden until the owner decides).
- Tool calls under a reply (L3): `tool-calls`, `tool-call`.
- Hire wizard: `hire-form`, `hire-name`, `hire-name-error`, `hire-role`, `hire-purpose`, `hire-team`, `hire-manager`, `hire-size`, `hire-web-note` (web access and the browser are switched in Profile, never through HR), `hire-notes`, `hire-submit`, `hire-skip`, `hire-cancel`.
- Sidebar footer (all widths): the status line, `pause-all` (a named "Pause all" button) and the Account button `tools-more`, which opens `tools-more-menu` with `more-theme` (its swatches `more-theme-option`) and `more-sign-out`.
- Every owner page's header has `back` (shown on phones, where the sidebar is hidden).
- Needs you (U6), shown only when `GET /api/session` has `features.requests: true` (otherwise /needs shows `needs-off` and the page never calls `/api/requests`; the upload button likewise follows `features.files`): `open-needs`, `needs-off`, `needs-count`, `needs-page`, `needs-tab`, `needs-error`, `needs-empty`, `needs-overdue`, `needs-promise`, `request-card`, `request-urgent`, `request-conversation`, `request-tainted`, `request-action`, `request-answer`, `request-option`, `request-approve-warning`, `request-text`, `request-send`, `request-snooze`, `request-snooze-for`, `request-dismiss`, `request-error`.
- Resources and model (R): `menu-resources`, `resources-dialog`, `resources-model`, `resources-preset`, `resources-cpus`, `resources-cpus-range`, `resources-memory`, `resources-memory-range`, `resources-host`, `resources-invalid`, `resources-load-error`, `resources-error`, `resources-cancel`, `resources-save`.
- Pause and daily limits (spec 06.2): `menu-limits`, `limits-dialog`, `limits-state`, `limits-tokens-bar`, `limits-actions-bar`, `limits-tokens`, `limits-actions`, `limits-invalid`, `limits-load-error`, `limits-error`, `limits-saved`, `limits-pause`, `limits-close`, `limits-save`, `agent-paused-tag`, `agent-limit-tag`.
- External agents (X, spec 07.5): `external-add`, `external-dialog`, `external-name`, `external-deny`, `external-deny-option`, `external-submit`, `external-error`, `external-token-panel`, `external-token`, `external-token-copy`, `external-token-done`, `external-hint`, `external-no-listener`, `external-loopback`, `external-token-rotate`, `external-token-revoke`, `external-token-revoke-confirm`, `external-tag`, `external-deny-edit`, `deny-dialog`, `deny-save`, `deny-saved`, `deny-error`, `deny-close`.
- Two-factor and web access: the ids listed in `packages/e2e/tests/twofa-ui.spec.ts` and `profile-web`, `web-warning`, `web-confirm`, `web-tag`; the browser switch (B2): `profile-browser`, `browser-needs-web`, `browser-restart`, `browser-note`.
- Live browser view (B3, owner only), shown only when `GET /api/session` has `features.browser: true` and the agent's browser is on: `browser-open` (header button; a DM always, a room for members browsing now), `browser-panel`, `browser-holder`, `browser-page`, `browser-mode`, `browser-close`, `browser-live`, `browser-shot`, `browser-live-off`, `browser-replaced`, `browser-ended`, `browser-error`, `browser-help`, `browser-help-reason`, `browser-take`, `browser-release`, `browser-release-note`, `browser-type`, `browser-type-text`, `browser-type-enter`, `browser-type-send`, `browser-restart-ask`, `browser-restart-now`, and for the floating view the top bar `browser-head` and its grip `browser-move`. The view floats as picture in picture (the owner's choice): it starts at the bottom right of the conversation, just above the message box, and can be dragged by its top bar or moved with the arrow keys on the grip, always kept on screen; Expand fills the window. The panel opens by itself when an agent here starts browsing or asks for help, at most once per browsing session after the owner closes it.
- Pairing with other Orcies (C2, Settings): `pair-section`, `pair-label`, `pair-create`, `pair-enter`, `pair-note`, `pair-error`, `pair-empty`, `pair-codes-waiting`; the code panel `pair-code-panel`, `pair-qr`, `pair-code` (the one-time secret: mask it in screenshots), `pair-code-copy`, `pair-countdown`, `pair-code-cancel`, `pair-code-state`, `pair-code-close`; paste `pair-paste-panel`, `pair-paste`, `pair-scan`, `pair-accept`; the fingerprint check `pair-fingerprint-panel`, `pair-fingerprint`, `pair-match`, `pair-mismatch`, `pair-waiting`; the list `pair-list`, `pair-row` (`data-id`), `pair-row-name`, `pair-row-status`, `pair-row-check`, `pair-cut`, `pair-cut-confirm`.
- AI providers (P0/P1): Hire `hire-provider` ("Which AI it runs on", shown whenever a provider is signed in: one card `hire-ai-<id>` per provider, a signed-out one greyed with `hire-ai-signin` saying to sign in under Settings), `hire-provider-name`, `hire-model`, `hire-provider-note`, `hire-no-provider`, `hire-settings-link`; Resources `resources-provider`; the header `provider-signed-out`, `provider-signed-out-settings`; Settings `providers-section`, `providers-note`, and per provider id `provider-<id>`, `provider-state-<id>`, `provider-signout-<id>`, the ChatGPT sign-in (D49) `provider-signin-<id>`, `provider-signin-flow-<id>`, `provider-signin-link-<id>`, `provider-signin-code-<id>` (masked until `provider-signin-show-<id>`; never reveal a live code in a screenshot), `provider-signin-copy-<id>`, `provider-signin-go-<id>` (copies the code and opens OpenAI's code page in one tap), `provider-signin-waiting-<id>`, `provider-signin-cancel-<id>`, `provider-signin-pending-<id>` with `provider-signin-restart-<id>` (after a 409), `provider-signin-error-<id>`, and Claude's sign-in hint `provider-hint-claude`. The e2e suite uses them with the id `openai` (listed here literally so the test-id check can match them): `provider-state-openai`, `provider-signout-openai`, `provider-signin-openai`, `provider-signin-flow-openai`, `provider-signin-link-openai`, `provider-signin-code-openai`, `provider-signin-show-openai`, `provider-signin-pending-openai`, `provider-signin-restart-openai`, `provider-signin-error-openai`, `provider-signin-cancel-openai`. An id written with `<id>` stands for that name with any provider id in place of `<id>`.
- Claude sign-in (D59 step 1, owner only): the banner while Claude is signed out `claude-banner` with `claude-banner-signin` (on a phone, at the top of the sidebar: `claude-banner-phone`, `claude-banner-phone-signin`); on Settings `claude-signin-open`, the masked field `claude-token` (never shows or holds the token as page text), `claude-token-save`, `claude-token-cancel`, `claude-signin-error`, `claude-signin-2fa`, `claude-signin-2fa-setup`, and `provider-signout-claude`, which asks first (`provider-signout-ask-<id>`, `provider-signout-confirm-<id>`, `provider-signout-cancel-<id>`, for every provider); the Home step `gs-claude`.
- Passwords (D57, owner only), at `/settings/passwords`, opened from Settings by `settings-passwords`: the page `passwords-page`, `vault-off` while agents can't use the vault yet, `vault-note`, `vault-load-error`, `vault-2fa` with `vault-2fa-setup`, `vault-empty`, `vault-list`. Adding: `vault-add`, the form `vault-form-new` with `vault-service`, `vault-new-account`, `vault-new-url`, the masked field `vault-new-secret` (never shows or holds the password as page text), `vault-new-secret-hint`, `vault-new-problem`, `vault-new-save`, `vault-new-cancel`. Each entry, by its service name: `vault-entry-<service>`, `vault-who-<service>`, `vault-share-<service>`, `vault-edit-<service>`, `vault-remove-<service>`; changing it `vault-form-<service>` with `vault-<service>-account`, `vault-<service>-url`, `vault-<service>-secret`, `vault-<service>-problem`, `vault-<service>-save`, `vault-<service>-cancel`; who may use it `vault-share-form-<service>`, `vault-grant-<service>-<agent name>`, `vault-share-short-<service>`, `vault-share-save-<service>`, `vault-share-cancel-<service>`; removing it asks first: `vault-remove-ask-<service>`, `vault-remove-confirm-<service>`, `vault-remove-cancel-<service>`.

## 2. Mobile app (iOS, native): later phase, not v1
- Same experience as the web for the owner: conversation list, chat, threads, Needs you with one-tap answers, push of important events (later), agents list, browser view.
- Sign-in via the native flow (one-time code + verifier), then the authenticator code screen if the owner has 2FA; session cookie and anti-forgery token handled by the app. Base address is a constant with a debug override.
- Requests carry the proper Origin and anti-forgery token on every write.

## 3. Accessibility and quality bar
- Keyboard-first on web (focus order, shortcuts), screen-reader labels, dark mode, responsive layout down to phone width, no horizontal scroll, readable contrast.

## 4. Acceptance
- Reload on a deep link opens that conversation.
- A message with markup in its text renders as text.
- Revoking a session logs that device out within seconds.
