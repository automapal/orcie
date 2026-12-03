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
