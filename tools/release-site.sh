#!/usr/bin/env bash
# #845: the release flow's site step. Run by scripts/release-brew.sh right after the GitHub release and the mirror, in the
# checkout of the commit being released. [automapal-orcie-be-2]
#   tools/release-site.sh <version> <checkout>
# 1. Writes site/index.html's download section from the latest release (tools/site-downloads.mjs), then checks it with
#    --check. The page must name <version>: if GitHub doesn't show the new release as the latest yet, this fails.
# 2. Deploys site/ to ORCIE_SITE_DEST (a local folder, or an rsync-over-ssh host:folder, set on the release Mac only), the
#    cloud's ORCIE_CLOUD_SITE_DIR. rsync puts each file in place by renaming a hidden temp file, and the cloud reads the
#    folder again when it changes (packages/cloud/src/site.ts, watchSite), so the new page is served with no restart.
# 3. When the page changed, pushes it to the branch release/site-v<version> and opens a pull request for it to main
#    (never a push to main). ORCIE_SITE_REMOTE (default the source repo on GitHub) and ORCIE_SITE_RELEASE_FILE (the
#    generator's --release) are for the tests (tools/test-release-site.sh).
# Exits 1 when any step fails, after saying which, so the release can't end with a stale page and no one told.
set -euo pipefail
ver="${1:?usage: tools/release-site.sh <version> <checkout>}"; src="${2:?usage: tools/release-site.sh <version> <checkout>}"
SRC_REPO="automapal/orcie"
remote="${ORCIE_SITE_REMOTE:-https://github.com/$SRC_REPO.git}"
gen=(node "$src/tools/site-downloads.mjs"); [ -z "${ORCIE_SITE_RELEASE_FILE:-}" ] || gen+=(--release "$ORCIE_SITE_RELEASE_FILE")
page="$src/site/index.html"
gh="${ORCIE_SITE_GH:-gh}"; rsync="${ORCIE_SITE_RSYNC:-rsync}"

"${gen[@]}" || { echo "site: the download section could not be written for orcie $ver."; exit 1; }
"${gen[@]}" --check || { echo "site: site/index.html failed its check after writing it."; exit 1; }
grep -qF "<h3 id=\"downloads\">Or download Orcie $ver</h3>" "$page" \
  || { echo "site: the latest release on GitHub isn't orcie $ver yet, so the page doesn't show it."; exit 1; }

# A failed deploy still opens the pull request below, and then exits 1.
failed=0
dest="${ORCIE_SITE_DEST:-}"
if [ -z "$dest" ]; then echo "site: ORCIE_SITE_DEST is not set; the cloud still serves the old page."; failed=1
elif [ "${dest#*:}" = "$dest" ] && [ ! -d "$dest" ]; then echo "site: ORCIE_SITE_DEST $dest is not a folder."; failed=1
elif "$rsync" -a "$src/site/" "$dest/"; then echo "site: deployed site/ for orcie $ver."
else echo "site: site/ could not be deployed to the cloud."; failed=1; fi

if git -C "$src" diff --quiet -- site/index.html; then echo "site: site/index.html already shows orcie $ver."; exit "$failed"; fi
branch="release/site-v$ver"
msg="$(mktemp)"; trap 'rm -f "$msg"' EXIT
printf '%s\n\n%s\n' "site: download section for orcie $ver" "Written by tools/release-site.sh in the release of $ver (#845)." > "$msg"
git -C "$src" add site/index.html && git -C "$src" commit -q -s -F "$msg" \
  && git -C "$src" push -q "$remote" "HEAD:refs/heads/$branch" \
  || { echo "site: the page for orcie $ver could not be pushed to $branch."; exit 1; }
"$gh" pr create --repo "$SRC_REPO" --base main --head "$branch" --title "site: download section for orcie $ver" \
  --body "The home page's download section for orcie $ver, from tools/release-site.sh (#845). It is already deployed to the cloud." >/dev/null \
  || { echo "site: no pull request for $branch; open one by hand."; exit 1; }
echo "site: opened a pull request for $branch."
exit "$failed"
