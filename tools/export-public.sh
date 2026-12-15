#!/bin/bash
# D92 step 4: the public export. A copy of a commit with removals, as one fresh commit, in a new local folder. No remote,
# nothing pushed. Usage: tools/export-public.sh <out-folder> [<ref>]   (default ref: origin/main). Author: automapal-backend-dev-2.
set -eu
out=$1; ref=${2:-origin/main}
[ ! -e "$out" ] || [ -z "$(ls -A "$out")" ] || { echo "export: $out is not empty" >&2; exit 1; }
mkdir -p "$out"
git archive "$ref" | tar -x -C "$out"
cd "$out"
# What we operate stays private (D92 step 1), and the team's own rules.
rm -rf packages/cloud deploy/vm docs/ops tools/cloud-root.mjs tools/cloud-seal.mjs tools/check-vm-units.mjs tools/test-check-vm-units.sh
# The public versions of the root files.
for f in README CONTRIBUTING SECURITY AGENTS; do cp "docs/publish/$f.md" "$f.md"; done
cp docs/publish/INSTALL.md docs/INSTALL.md; cp docs/publish/BETA.md docs/BETA.md # public docs the README links to
rm -rf docs/publish   # STEP4.md names where every secret lives: it never goes public
# The lockfile without the private package (its workspace folder is gone).
node -e '
const fs=require("fs"); const l=JSON.parse(fs.readFileSync("package-lock.json","utf8"));
delete l.packages["packages/cloud"]; delete l.packages["node_modules/@orcie/cloud"];
fs.writeFileSync("package-lock.json", JSON.stringify(l,null,2)+"\n");'
# No dangling relative link, and no mention of the private operations folder, in any public markdown file (checked before the commit).
node tools/check-links.mjs . --forbid 'docs/ops/' || { echo "export: the public tree has dangling links or private references; nothing committed" >&2; exit 1; }
git init -q .
git add -A
git -c user.name="automapal inc" -c user.email=automapal.dev@gmail.com commit -q -s -m "Orcie: first public commit"
echo "exported $ref to $out: $(git rev-parse --short HEAD)"
