# claude-signin-paste (D59 step 1: Claude sign-in no longer blocks setup; pasted-token sign-in from the page)

- `packages/contract/src/providers.ts`: `CLAUDE_TOKEN_PATTERN`, `CLAUDE_TOKEN_MAX`, `CLAUDE_TOKEN_BODY_MAX`, `normalizeClaudeToken`, `isClaudeToken`, `CLAUDE_TOKEN_HINT` and the `token_invalid` / `bad_request` codes, as agreed in #automapal and recorded in D59. The `oat` prefix was checked by the commander against a real `claude setup-token` token (prefix only). New, no old code.
- `packages/server/test/claude-token.test.ts`: new.
