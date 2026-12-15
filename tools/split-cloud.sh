#!/usr/bin/env bash
# D92 step 1: prepares the private `automapal/orcie-cloud` layout from this checkout, in a directory you name. It creates no repository
# and pushes nothing: the owner decides when (D92 step 4). What goes private is what Automapal operates: packages/cloud, the cloud's
# tools, deploy/vm and docs/ops. The public code the cloud's tests need (the instance client, contract, the conformance checks) comes in
# as a git submodule at vendor/orcie (pinned to a sha at step 4); packages/cloud/test/public.ts is the only file that names it.
#
#   tools/split-cloud.sh <out-dir> [--vendor <public-checkout>]
#
# --vendor copies a public checkout into vendor/orcie (and links its node_modules) so the layout can be tested here before a real
# submodule exists (the submodule itself is added at step 4). Author: automapal-backend-dev-2.
set -euo pipefail
out="${1:-}"; [ -n "$out" ] || { echo "usage: tools/split-cloud.sh <out-dir> [--vendor <public-checkout>]" >&2; exit 2; }
vendor=""; [ "${2:-}" = "--vendor" ] && vendor="${3:?--vendor needs a path}"
here="$(cd "$(dirname "$0")/.." && pwd)"
[ ! -e "$out" ] || [ -z "$(ls -A "$out" 2>/dev/null)" ] || { echo "$out exists and is not empty" >&2; exit 1; }
mkdir -p "$out/packages" "$out/tools" "$out/deploy" "$out/docs" "$out/.github/workflows"
cd "$here"
copy() { mkdir -p "$out/$(dirname "$1")"; cp -R "$1" "$out/$1"; }
copy packages/cloud; copy tools/cloud-root.mjs; copy tools/cloud-seal.mjs; copy deploy/vm; copy docs/ops
rm -rf "$out/packages/cloud/node_modules" "$out/packages/cloud/dist"
cp tsconfig.base.json "$out/tsconfig.base.json"
# A private service repo is not Apache-2.0 (owner's D92 split: only what we publish is open): all rights reserved, no NOTICE.
printf 'Copyright (c) 2026 Automapal Inc. All rights reserved.\n\nThis repository is private and proprietary. No licence to use, copy, modify or distribute\nits contents is granted. (The public repository github.com/automapal/orcie is Apache-2.0; it is a\nseparate work and is not covered by this notice.)\n' > "$out/LICENSE"
pj="$out/packages/cloud/package.json"
sed 's#"license": "Apache-2.0"#"license": "UNLICENSED"#' "$pj" > "$pj.new" && mv "$pj.new" "$pj"
# The public code sits at vendor/orcie; the cloud's tests reach it only through test/public.ts.
pub="$out/packages/cloud/test/public.ts"   # portable: no `sed -i` (GNU and BSD differ)
sed 's#\.\./\.\./server/src/#../../../vendor/orcie/packages/server/src/#; s#\.\./\.\./contract/#../../../vendor/orcie/packages/contract/#; s#\.\./\.\./relay/src/#../../../vendor/orcie/packages/relay/src/#' "$pub" > "$pub.new" && mv "$pub.new" "$pub"
cat > "$out/package.json" <<'J'
{
  "name": "orcie-cloud",
  "private": true,
  "license": "UNLICENSED",
  "workspaces": ["packages/cloud", "vendor/orcie/packages/contract"],
  "scripts": {
    "build": "npm run build -w @orcie/contract && npm run build -w @orcie/cloud",
    "test": "npm run build -w @orcie/contract && npm run test -w @orcie/cloud",
    "typecheck": "npm run build -w @orcie/contract && npm run typecheck -w @orcie/cloud"
  },
  "devDependencies": { "typescript": "^5.6.0", "vitest": "^5.1.2", "@types/node": "^22.0.0" }
}
J
printf 'node_modules\ndist\n*.tsbuildinfo\n' > "$out/.gitignore"
cat > "$out/.gitmodules" <<'J'
[submodule "vendor/orcie"]
	path = vendor/orcie
	url = https://github.com/automapal/orcie.git
J
cat > "$out/.github/workflows/ci.yml" <<'J'
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy: { matrix: { node: [22, 26] } }
    steps:
      - uses: actions/checkout@v4
        with: { submodules: true }
      - uses: actions/setup-node@v4
        with: { node-version: "${{ matrix.node }}" }
      - run: npm install   # no lockfile yet: step 4 commits package-lock.json, and this becomes `npm ci`
      - run: npm run typecheck
      - run: npm test
J
cat > "$out/README.md" <<'J'
# orcie-cloud (private)

The Automapal cloud service and what operates it: `packages/cloud`, the cloud's signing-key tools, `deploy/vm` and `docs/ops`.
The public code its tests need is the submodule `vendor/orcie` (github.com/automapal/orcie). **Not pinned yet**: `.gitmodules` only says
where it lives. Step 4 (D92) runs `git submodule add https://github.com/automapal/orcie.git vendor/orcie`, checks out a named sha
(`git -C vendor/orcie checkout <sha>`), commits the gitlink and `package-lock.json`, and switches CI from `npm install` to `npm ci`.
After that, bump the pin on purpose, so a public change can't break this repo unseen. `packages/cloud/test/public.ts`
is the only file that names it. `packages/cloud/test/conformance.test.ts` runs the public conformance checks against the real cloud,
the same ones the public fake passes in the public repo.

Built by `tools/split-cloud.sh` in the public repo. Author: automapal-backend-dev-2.
J
if [ -n "$vendor" ]; then
  mkdir -p "$out/vendor/orcie"
  # portable copy (no `cp --parents`): the public checkout's tracked files, minus what goes private
  (cd "$vendor" && git ls-files) | while IFS= read -r f; do
    case "$f" in packages/cloud/*|docs/ops/*|deploy/vm/*) continue;; esac
    [ -f "$vendor/$f" ] || continue
    mkdir -p "$out/vendor/orcie/$(dirname "$f")"; cp "$vendor/$f" "$out/vendor/orcie/$f"
  done
  [ -d "$vendor/node_modules" ] && ln -s "$vendor/node_modules" "$out/node_modules"
fi
echo "layout written to $out"
