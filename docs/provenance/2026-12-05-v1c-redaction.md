# v1c-redaction (V 1b redaction, stacked on v1b-vault-routes)

- `packages/server/src/domain/redact.ts`: `redact` ported from legacy/import @ 6e5c523 `server/src/vault.ts` (replace each secret with `[password:<service>]`, longest first). New here: the trie with leftmost-longest matching, the stream hold-back and flush, the 8-character floor from the contract (the old code used 6), the plain `[redacted]` for secrets not granted to the agent, the counts and `quiet` for log lines, and `redactDeep` for tool arguments.
- `packages/server/src/adapters/sqlite-vault.ts` `redactionSecrets`, the router wiring (per-turn redactor, `vault.redacted` / `vault.redacted_ungranted` once per turn with a count, the owner notice on the first ungranted match) and `test/redact.test.ts`: new, no old code.
