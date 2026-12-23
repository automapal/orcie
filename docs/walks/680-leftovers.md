# #680 leftovers: the flat packages/server/test/*.test.ts after slice 13

[automapal-orcie-be] Base: be/680-642-folder (slice 13). 210 flat files are left. be-4's open slices already move 38 of them
(listed first, and not to be moved twice). Each of the rest has a proposed folder, by what it tests. A folder marked new needs a GROUP_FOLDERS
entry. Nothing is moved on this branch.

- **(be-4 slice 4-main: members/)** (4): d116-cap, d116-member-dm, d116-restricted, d88a-member-reach
- **(be-4 slice 4-main: peers/)** (4): peer-registry, peers, peers-relay, peers-store-clock
- **(be-4 slice 7: instance/)** (6): d107-cli, d107-listener, d107-tailscale, d97a-instance-cert, d97a-instance-key, d97a-instance-order
- **(be-4 slice 7: providers/)** (17): claude-provider, d103-gemini, d112-openrouter, d138b-deepseek-key, deepseek-provider, gemini-login, gemini-rules, hr-provider, openai-provider, openai-rules, openrouter-models, openrouter-rules, provider-accounts, provider-keys, provider-models, providers, providers-not-set-up
- **(be-4 slice 7: runtime/)** (7): docker-probe, docker-races, docker-runtime, resources, resources-engine-cache, vm-harden, vm-wiring
- **providers/ (be-4's; sign-in, switch, images, model proxy)** (15): account-models, b385-image-builder, b385-provider-setup, claude-signin, claude-signin-image, claude-token, codex-hire, d100-switch, d138-retired-models-restart, d148-no-claude-default, d49-cancel-qa, d49-signin-qa, images-building-notice, images-building-queue, model-proxy
- **runtime/ (be-4's; engine, Colima VM, disk, sudo)** (6): colima-host-block, d71-sudo, d71-sudo.docker, disk-size, engine, system-vm
- **instance/ (be-4's; listeners the owner switches)** (3): live-listeners, public-cli, public-mode
- **browser/** (10): apparmor-profile, chromium-policy, d122-vault-request, d129-browser-calls, d130-help-resume, d62-on-demand, d67-fill-guard, d67-fill-hold, p633-download-limit, release-live-host
- **signin/** (5): d141-2fa-enroll, d94, idp-checker, idp-checker-fixtures, twofa
- **cloud/** (3): d143-connect, d143-device-link, d92-cloud-profile
- **members/** (10): d108-relaxed, d113-invite-links, d115-approvals, d115-dm-privacy, d115-names, d115-router, display-name, invites, invites-routes, stream-filter
- **rooms/** (8): archived-rooms-hidden, d105-room-name, d106-rooms, d119-shareable, d119-shared-rooms, d85-room-delete, new-agent-room-flow, trust-room
- **peers/** (14): c198-invites-expire, c198-remove-orcie, d111-dup-names, d111-wired, d128-delivery-store, d98-owner-api, guest-restricted-wired, invite-client, name-statement, net-pending, paired-peer, restricted-gate, restricted-turn, sqlite-pairing
- **lan/** (1): c2-lan-pairing
- **connectors/** (1): connected-agents
- **external/** (1): d203-scenario43
- **host/** (1): d195-tmux-link
- **core/** (2): d91-review, sqlite-setup
- **new install/ (install.sh, launcher, server install, update)** (17): autostart, d117-server-install, d117-upgrade-launcher, d121-update, d121-update-route, d139-install-mirror, d139-mirrors, d142-server-up, d187-install, d187-setup-help, d203-scenario30, d231-root-install, launcher-commands, orcie-wrapper, p643-install-binary, safe-cwd, server-env-passthrough
- **new ops/ (fleet, doctor, drain, data dir, second stack, export/import)** (11): d131-bundle, d131-export, d131-import, data-dir-lock, doctor-route, drain-route, drain-router, fleet-cli, fleet-routes, ops, stack
- **new http/ (route table, static files, keep-alive, test switches)** (7): contract, keep-alive, keepalive-drain, release-check-routes, route-registry, static-files, test-switches
- **new router/ (turns: addressing, claim, history, wake, notices, language)** (12): d140-locale, d140d-language, d87-claim, d87-history, fake-echo-no-mention, notice-codes, notice-gate, notice-reasons, recall-full-history, reply-last-block, routing, wake-cap
- **new security/ (taint, relaxed mode, gates, redaction, secrets in chat, audit)** (16): audit-gaps, code-host, credentials, cross-turn-token, d102-relaxed, d102-relaxed-sites, d108-host-relaxed, d145-audit-wired, d207-secret-in-chat, d211-vault-secret-in-chat, d224-gated-tools-tainted, d34-label, egress-recheck, redact, tool-detail-redact, tool-gate
- **new tools/ (agent tools: activity, requests, tasks, report, memory, search, self-edit, profile)** (13): activity-describe, activity-detail, activity-refused, d124-report, gpt-dm-ids, memory, profile, requests, search, self-edit, self-edit-flow, sqlite-activity, tasks
- **new hiring/ (HR: hire_agent, plan, org chart, managers)** (5): d125-managers, d206-hr-org, hire-plan, hire-plan-route, hiring
- **new files/ (G5 files, fetch/share_file, orphan bytes)** (3): d85-orphan-file-bytes, file-tools, files
- **new usage/ (D120 usage, #374 buckets, #454 by model)** (4): d120-usage, d120-usage-route, d374-usage-buckets, d454-by-model
- **new support/ (tests of test-support/ stand-ins)** (3): fake-provider-script-for-agent, fake-provider-turns-cap, test-rsa
- **stays flat (its own test asserts it is in units)** (1): test-groups

Notes:
- d108-relaxed and d116-restricted have a D115 (two owners) header, so they go with the d115-* files in members/.
- test-groups.test.ts stays flat: its test "keeps this file itself in units" needs it there.
- Nine new folders. Each is one slice, except that install/ and ops/ could share one. tools/ and security/ are the biggest (13 and 16 files).

[automapal-orcie-be]
