# 10 Acceptance scenarios (black-box; each must pass against any implementation)

Format: Given / When / Then. Implementers write these as automated tests first.

## Conversations
1. Given two agents in a room, when the owner asks one by name, then only that agent replies and the other sees the exchange on its next turn.
2. Given agents chatting in a room, an agent pair or an owner DM, when they post many messages in a row with no human message, then fan-out never pauses and no paused notice is posted (D146); the daily limits bound the cost.
3. Given a reply posted in a thread, then the room's unread count and last message do not change, and the thread view shows the reply.
4. Given an agent is sent a message while its turn is running, then it is processed in the next turn, in order, none lost.
5. Given the server restarts mid-turn, then no stored message is lost and the turn is retried.

## Memory
6. Given the owner tells agent A a fact in a DM, when asked in a room later, then A recalls it.
7. Given a member writes in a room, then that text never appears in memory, journal or recall for a later owner turn.
8. Given a tainted turn, then the turn prompt contains no long-term memory block.

## Security
9. A member message containing a forged speaker line shows as a notice, not as the owner.
10. A body that tries to set the sender, taint or role is rejected.
11. A member cannot read the owner's DM with an agent, the access list, audit, requests, tasks, vault or live view; each looks like it does not exist.
12. Disabling a member ends their live stream within seconds.
13. A tainted agent is refused: vault, hire/edit, reminders, promises, remember/recall, room reading, file upload, browser help, approval redemption; each refusal is audited.
14. An agent that forges or omits its conversation hint after handling a member message is still refused.
15. Taint ends only after the owner writes a newer message and the agent has handled it; chatter, time and restart do not end it.
16. Owner routes require an owner session that passed 2FA; service token, member, agent and 2FA-pending owner are refused and audited.
17. Five wrong 2FA codes lock verification, including for a correct code, and the lock survives a restart.
18. Public host: wrong Host, wrong Origin, duplicate Host, absolute-URI request are refused; the local-only paths are refused on the public name.
19. Member rate limits (20/min, 200/h) survive a restart.

## Requests and approvals
20. An agent cannot answer, approve or read another agent's request.
21. An approval cannot be redeemed twice, after 24 hours, or for different action text.
22. A tainted request's answer message is tainted.

## Autonomy and tasks
23. A paused agent starts no turn; resume delivers missed messages.
24. At the action budget a running turn is cancelled and its result dropped.
25. A member-influenced agent task is created held and cannot start until approved.
26. An agent at autonomy off is refused on task routes.

## Agents and operations
27. Hire via the wizard; the agent answers a DM and survives a restart with memory.
28. Lay off keeps history readable.
29. An agent the owner excluded from receiving a code-hosting credential cannot authenticate to the code host from inside its container.
30. Starting the server from a different working folder does not change which version of the code runs: it always reports the version of the installation it belongs to. The server exposes one status endpoint that reports the release version and the build (commit) identifier and nothing else (no host, path or person); the test asserts those two values.
31. A hire request relayed by another agent (not a human turn) is refused.

## v1.1 decisions
34. When an owner message ends taint, the agent continues in a fresh session in that conversation; the earlier member text is not in its context except as tagged, neutralized recent history.
35. A turn in a conversation that anyone but the owner can read gets no memory block from owner-only conversations, and recall is limited to that conversation. **Superseded by D93 (owner decision, 2026-12-07/08):** an agent's full context, owner DMs included, goes to every conversation and `recall` searches all of them; member and peer text still taints the turn.
36. A member sees only rooms explicitly granted; an agent grant alone shows nothing; a room the agent joins later stays hidden until granted.
37. A room reply that was not asked for, with no tool work, and is at most five words from the configured list (default list: ok, okay, thanks, thank you, got it, noted, will do, sounds good, agreed) is dropped; a longer or asked reply is posted.
38. A turn interrupted by a restart is retried at most twice, and the agent is told it is a retry.
39. Messages in agent-to-agent chats do not change the owner's unread total.

## v1.1.9 decisions
40. Setup on a fresh checkout ends with the web interface answering on the chosen local port, with or without a provider signed in (D59); with none signed in, agents show `provider_signed_out` and the owner sees the sign-in banner.
41. An agent on provider A never receives provider B's token, and a turn for it runs with provider A's adapter. A connected agent receives no provider token at all. After provider A is removed, its agents take no turns and get a system notice; none is run on provider B.
42. An agent in two rooms and one direct message has three separate sessions; a fact told in its direct message reaches it in a room only through its memory block.
43. A connected agent in a room gets a session for that room separate from its direct message; messages of a conversation it is not in are never sent to its service; its replies are tainted. Adding it to a room needs the owner's confirmation, and only messages posted after it joined are sent. Removing it from the room ends that room's session. While its service is unreachable a system notice names it, and its delivery positions stay where they were, so the held messages are delivered once the service is back.

## Clients
32. A deep link opens the right conversation after reload.
33. Markup in message text renders as text.

## Testability requirements (needed so the scenarios above can be automated)
- **Controllable clock:** every time-dependent rule (rate windows, lockouts, expiries, loop windows, reminders, budgets) reads time from one source a test can set and advance.
- **Restart hook:** the test harness can stop and restart the server (including an abrupt kill) against the same data, to test scenarios 2, 5, 17, 19 and 38.
- **Mid-turn kill:** the fake AI adapter can be told to block, so a test can kill the server while a turn is running (scenarios 5 and 38).
- **Fake AI adapter:** scripted replies, tool calls and delays, deterministic, used by every scenario that involves an agent.
- **Test-mode sign-in:** a fake Google sign-in exists only when an explicit test flag is set, and the server refuses to start in public mode with it on.
- **Real-model checks:** scenarios that depend on a model's behavior (1, 6, 27) are automated against the scripted fake adapter by asserting on prompt contents and routing; a documented manual smoke test with the real model runs before each release.
- **Configurable defaults:** every limit in the spec can be set low in tests.
