#!/bin/sh
# [automapal-orcie-fe-2] #680 step 3: proves tools/check-test-imports.sh passes a server test that imports from its own folder,
# test-support and packages by name, and refuses one that imports another folder (or, step 4, another test/ group folder), another package, or a stale allow entry.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cd "$tmp"; git init -q
mkdir -p packages/server/src/vault/store packages/server/src/cloud packages/server/test/peers packages/server/test/units packages/server/test-support packages/agent/src tools
check() { sh "$here/check-test-imports.sh" >"$tmp/out" 2>&1; }
pass() { check || { echo "FAIL: $1 was refused:" >&2; cat "$tmp/out" >&2; exit 1; }; }
refuse() { if check; then echo "FAIL: $1 was accepted" >&2; exit 1; fi; grep -qF -- "$2" "$tmp/out" || { echo "FAIL: $1: no '$2' in:" >&2; cat "$tmp/out" >&2; exit 1; }; }
add() { printf '%s\n' "$2" > "$1"; git add -A; }

: > tools/check-test-imports.allow
add packages/server/src/vault/vault.test.ts 'import { open } from "./index.js";
import { rows } from "./store/rows.js";
import {
  fakeClock,
} from "../../test-support/clock.js";
import { describe } from "vitest";
import { Agent } from "@orcie/contract";
const later = await import("./later.js");'
add packages/server/test/flat.test.ts 'import { startServer } from "../src/adapters/http/server.js";
import { owner } from "./browser-auth.js";
import "../test-support/setup.js";
export { x } from "../src/domain/x.js";'
add packages/server/test/peers/c3-x.test.ts 'import { startServer } from "../../src/adapters/http/server.js";
import { owner } from "../../test-support/browser-auth.js";
import { link } from "./link.js";'
pass "a clean tree"

add packages/server/test/units/u.test.ts 'import { link } from "../peers/link.js";'
refuse "a group test importing another group" '"../peers/link.js" is outside packages/server/test/units and packages/server/src'
git rm -qf packages/server/test/units/u.test.ts

add packages/server/test/peers/up.test.ts 'import { x } from "../flat-helper.js";'
refuse "a group test importing the flat test folder" '"../flat-helper.js" is outside packages/server/test/peers and packages/server/src'
git rm -qf packages/server/test/peers/up.test.ts

add packages/server/test/into.test.ts 'import { link } from "./peers/link.js";'
refuse "a flat test importing a group folder" '"./peers/link.js" is in a group folder of packages/server/test'
git rm -qf packages/server/test/into.test.ts

add packages/server/src/cloud/cloud.test.ts 'import { open } from "../vault/index.js";'
refuse "a leaf test importing a sibling leaf" 'packages/server/src/cloud/cloud.test.ts: "../vault/index.js" is outside packages/server/src/cloud'
git rm -qf packages/server/src/cloud/cloud.test.ts

add packages/server/src/vault/up.test.ts "const m = await import('../../test/browser-auth.js');"
refuse "a leaf test importing the flat test folder" '"../../test/browser-auth.js" is outside packages/server/src/vault'
git rm -qf packages/server/src/vault/up.test.ts

add packages/server/test/agent.test.ts 'import { tools } from "../../agent/src/tools.js";'
refuse "a flat test importing another package's source" '"../../agent/src/tools.js" is outside packages/server/src and test (packages/agent/src/tools.js)'
refuse "the same" "list it in tools/check-test-imports.allow"
add tools/check-test-imports.allow 'packages/server/test/agent.test.ts ../../agent/src/tools.js  # why'
pass "an allowed exception"

git rm -qf packages/server/test/agent.test.ts
refuse "a stale allow entry" 'the allow entry "../../agent/src/tools.js" matches no import any more'
add tools/check-test-imports.allow ''

add packages/server/test/deep.test.ts 'import { suite } from "@orcie/contract/test/cloud-conformance.js";'
refuse "a deep import into another package's tests" "\"@orcie/contract/test/cloud-conformance.js\" is another package's tests"
git rm -qf packages/server/test/deep.test.ts

# Only server tests are checked; strings that merely mention "from" are not imports.
add packages/agent/src/a.test.ts 'import { x } from "../../server/src/x.js";'
add packages/server/test/words.test.ts 'const s = "taken from the list"; const t = fromage("../../x");'
pass "a non-server test and words that aren't imports"
echo "test-import check: ok"
