# Old Orcie backend: reference bundle for V, R and LC (D38)

Files:
- vault.ts: sealing (AES-256-GCM, HKDF from the server secret), redaction, entry checks, forgiving lookup (+tag emails).
- resources.ts: presets, machine bounds, validation, the live/restart plan for a change, disk shrink guard (85%), usage levels.
- disk.ts: per-agent disk quota as a loop-mounted ext4 image inside the Docker VM (create, grow live, shrink offline, migrate with a checked copy, destroy).
- index-excerpt-lifecycle-vault.ts: lines 155-360 of the old server: recreate, workspace archive, lay-off (remove with optional archive, notes moved aside), resource apply, vault save/view, redaction applied to agent output.

What D37/D36 and our hardening change (old code is weaker here):
- No PreToolUse gate, no host pinning after `vault get`, no "never resume a session that held a secret". Build those from D37.
- Redaction used a 6-character minimum; D37: store under 8 OK, never grant under 8.
- Vault key derived from one server secret file; ours uses server.key with a separate derived key.
- disk.ts runs privileged commands in the VM with sudo; D36 rule 3: that work goes in its own labelled helper container, reviewed by QA, never loosening the agent's hardening.
- Memory changes must keep --memory-swap equal to --memory (D34).
- Names and routes differ: use our proto contract, agent ids (not names), and the audit log.
