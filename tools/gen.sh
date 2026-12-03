#!/bin/sh
# Lint the central model and regenerate TypeScript and Python code from it.
# Fails if any tool is not the pinned version (tools/versions.env).
set -eu
cd "$(dirname "$0")/.."
. tools/versions.env

BUF=node_modules/.bin/buf
ES=node_modules/.bin/protoc-gen-es

have=$("$BUF" --version)
[ "$have" = "$BUF_VERSION" ] || { echo "buf $have, want $BUF_VERSION" >&2; exit 1; }
have=$("$ES" --version | awk '{print $NF}' | sed 's/^v//')
[ "$have" = "$PROTOC_GEN_ES_VERSION" ] || { echo "protoc-gen-es $have, want $PROTOC_GEN_ES_VERSION" >&2; exit 1; }
have=$(protoc --version | awk '{print $2}')
[ "$have" = "$PROTOC_VERSION" ] || { echo "protoc $have, want $PROTOC_VERSION" >&2; exit 1; }

"$BUF" lint proto
"$BUF" generate --template buf.gen.yaml
"$BUF" build proto -o .gen-image.binpb
node tools/gen-rules.mts .gen-image.binpb packages/contract/gen/rules.ts py/orcie_contract/gen/rules.py
rm -f .gen-image.binpb
touch py/orcie_contract/gen/__init__.py py/orcie_contract/gen/orcie/__init__.py py/orcie_contract/gen/orcie/v1/__init__.py
