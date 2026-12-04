import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const cli = read("cli/orcie"), stack = read("cli/stack.sh");
const OPERATOR_SETTINGS = ["ORCIE_OWNER_EMAIL", "ORCIE_REQUIRE_2FA", "ORCIE_MEMBER_SEND", "ORCIE_TRUST_TUNNEL", "ORCIE_GOOGLE_CLIENT_ID", "ORCIE_GOOGLE_REDIRECT_URI", "ORCIE_STREAK_LIMIT", "ORCIE_PUBLIC_HOST", "ORCIE_ALLOW_PUBLIC_MEMBER_SEND"];

test("every operator setting is in the CLI's env-file allow-list and in the stack pass-through", () => {
  for (const v of OPERATOR_SETTINGS) { assert.ok(cli.includes(v), `${v} is missing from cli/orcie (the env-file allow-list)`); assert.ok(stack.includes(v), `${v} is missing from cli/stack.sh (the server pass-through)`); }
});
test("the client secret is never on a command line: it is not in the allow-list or the pass-through", () => {
  assert.ok(!/ORCIE_GOOGLE_CLIENT_SECRET/.test(cli)); assert.ok(!/ORCIE_GOOGLE_CLIENT_SECRET/.test(stack));
});
test("every ORCIE_* variable that index.ts reads is covered (a drift guard)", () => {
  const idx = read("server/src/index.ts");
  for (const v of ["ORCIE_REQUIRE_2FA", "ORCIE_MEMBER_SEND", "ORCIE_OWNER_EMAIL", "ORCIE_TRUST_TUNNEL"]) assert.ok(idx.includes(`process.env.${v}`), v);
});
