#!/bin/sh
# [automapal-orcie-be-3] QA-1 #916: proves tools/check-test-resolve.mjs passes test imports that resolve to one tracked file
# (a .js import of .ts source, a package by name through its "exports", a built dist/ target, a built-in, an installed package)
# and refuses a missing path, a .js shadow next to its .ts, an untracked file, a subpath missing from "exports" or pointing at
# nothing, a package that isn't installed, a missing new URL(...) file, and a stale allow entry.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "${TMPDIR:-/tmp}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cd "$tmp"; git init -q
mkdir -p packages/lib/src packages/app/src packages/app/test/support tools node_modules/vitest
echo '{"name":"vitest"}' > node_modules/vitest/package.json # installed, not tracked: like a real checkout after npm ci
printf 'node_modules/\n' > .gitignore
check() { ORCIE_TEST_RESOLVE_ALLOW="$tmp/tools/check-test-resolve.allow" node "$here/check-test-resolve.mjs" >"$tmp/out" 2>&1; }
pass() { check || { echo "FAIL: $1 was refused:" >&2; cat "$tmp/out" >&2; exit 1; }; }
refuse() { if check; then echo "FAIL: $1 was accepted" >&2; exit 1; fi; grep -qF -- "$2" "$tmp/out" || { echo "FAIL: $1: no '$2' in:" >&2; cat "$tmp/out" >&2; exit 1; }; }
add() { printf '%s\n' "$2" > "$1"; git add -A; }

add package.json '{"name":"root","private":true,"workspaces":["packages/*","tools"]}'
add tools/package.json '{"name":"@orcie/tools","exports":{"./ext":"./ext.mjs"}}' # a workspace outside packages/ (#926)
add tools/ext.mjs 'export const e = 1;'
add packages/lib/package.json '{"name":"@orcie/lib","exports":{".":"./dist/main.js","./tools":{"types":"./src/tools.ts","import":"./src/tools.ts"},"./x/*":"./src/x/*.ts"}}'
add packages/lib/src/tools.ts 'export const t = 1;'
mkdir -p packages/lib/src/x; add packages/lib/src/x/one.ts 'export const o = 1;'
add packages/app/package.json '{"name":"@orcie/app"}'
add packages/app/src/core.ts 'export const c = 1;'
add packages/app/src/view.tsx 'export const v = 1;'
add packages/app/src/plain.mjs 'export const p = 1;'
add packages/app/test/support/fixture.json '{}'
add packages/app/test/support/helper.ts 'export const h = 1;'
add packages/app/test/app.test.ts 'import { describe } from "vitest";
import { readFileSync } from "node:fs";
import path from "path";
import { c } from "../src/core.js";
import { v } from "../src/view.js";
import { p } from "../src/plain.mjs";
import "./support/helper.js";
import type { T } from "./support/helper";
import { lib } from "@orcie/lib";
import { t } from "@orcie/lib/tools";
import { o } from "@orcie/lib/x/one";
import { e } from "@orcie/tools/ext";
export { c as d } from "../src/core.js";
vi.mock("../src/core.js", () => ({}));
const later = await import("./support/helper.js");
const main = createRequire(import.meta.url).resolve("@orcie/lib/tools");
const fx = new URL("./support/fixture.json", import.meta.url);
const dir = new URL("../src/", import.meta.url);
const built = new URL("../dist/main.js", import.meta.url);
// import { gone } from "./gone.js";
/* import { gone } from "./gone.js"; */
expect(labels()).toEqual(["Export and import", "System"]);'
pass "a clean tree"

add packages/app/test/missing.test.ts 'import { x } from "../src/gone.js";'
refuse "a missing relative path" 'packages/app/test/missing.test.ts: "../src/gone.js" does not resolve: no packages/app/src/gone.js'
git rm -qf packages/app/test/missing.test.ts

add packages/app/src/core.js 'export const c = 0;'
refuse "a stale .js next to its .ts" '"../src/core.js" is shadowed: packages/app/src/core.js and packages/app/src/core.ts are both tracked'
git rm -qf packages/app/src/core.js

add packages/app/test/local.test.ts 'import { x } from "./untracked.js";'
echo 'export const x = 1;' > packages/app/test/untracked.ts # on disk only: a fresh CI checkout won't have it
refuse "an untracked file" '"./untracked.js" does not resolve'
rm packages/app/test/untracked.ts; git rm -qf packages/app/test/local.test.ts

add packages/app/test/sub.test.ts 'import { x } from "@orcie/lib/secret";'
refuse "a subpath not in exports" '"@orcie/lib/secret" is not in the "exports" of @orcie/lib'
git rm -qf packages/app/test/sub.test.ts

add packages/app/test/tools.test.ts 'import { x } from "@orcie/tools/other";'
refuse "a subpath a root-level workspace doesn't export" '"@orcie/tools/other" is not in the "exports" of @orcie/tools'
git rm -qf packages/app/test/tools.test.ts

add packages/app/test/star.test.ts 'import { x } from "@orcie/lib/x/two";'
refuse "an exports target that is not there" '"@orcie/lib/x/two" resolves to packages/lib/src/x/two.ts through @orcie/lib'
git rm -qf packages/app/test/star.test.ts

add packages/app/test/req.test.ts 'const m = createRequire(import.meta.url).resolve("@orcie/lib/main");'
refuse "a spawned script resolved by name" '"@orcie/lib/main" is not in the "exports" of @orcie/lib'
git rm -qf packages/app/test/req.test.ts

add packages/app/test/dep.test.ts 'import { render } from "@testing-library/react";
import fs from "node:nope";'
refuse "a package that is not installed" '"@testing-library/react" is not installed'
refuse "a node: name that is not a built-in" '"node:nope" is not a Node built-in'
git rm -qf packages/app/test/dep.test.ts

add packages/app/test/url.test.ts 'const f = readFileSync(new URL("../src/gone.txt", import.meta.url));'
refuse "a missing new URL file" 'new URL("../src/gone.txt") does not resolve'
add tools/check-test-resolve.allow 'packages/app/test/url.test.ts ../src/gone.txt  # written by the test before it reads it'
pass "an allowed exception"

git rm -qf packages/app/test/url.test.ts
refuse "a stale allow entry" 'the allow entry "../src/gone.txt" matches no refused import any more'
echo "test-check-test-resolve: ok"
