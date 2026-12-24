#!/usr/bin/env bash
# Tests for tools/release-site.sh (#845), run by tools/local-ci.sh. Each case builds a throwaway checkout with this repo's
# site/index.html and generator, a bare repo as a tripwire remote, and fake gh and rsync that log what they were asked.
# #271 (the lead): the step opens no branch or pull request, so every case checks gh never runs and nothing is pushed.
# [automapal-orcie-be-2]
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/.." && pwd)"; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
mkdir -p "$t/bin"
cat > "$t/bin/gh" <<'EOF'
#!/usr/bin/env bash
echo "gh $*" >> "$T_LOG"
EOF
# rsync -rtp --delete <src>/ <dest>/: a plain copy is enough here (rsync may not be installed where CI runs). A failure
# writes a line naming the host to stderr, which the step must not print.
cat > "$t/bin/rsync" <<'EOF'
#!/usr/bin/env bash
echo "rsync $*" >> "$T_LOG"
[ "${T_RSYNC_FAIL:-0}" = 0 ] || { echo "ssh: connect to host vm.internal.example port 22: refused" >&2; exit 12; }
cp -R "$3." "$4"
EOF
chmod +x "$t/bin/gh" "$t/bin/rsync"
# The step is given the fakes by path, so it can never fall back to the real gh (which would open a real pull request)
# when the temp folder can't run programs (a noexec /tmp: set TMPDIR). Any gh that still runs is pointed at no host.
T_LOG=/dev/null "$t/bin/gh" || { echo "release-site tests: can't run programs in $t (noexec?); set TMPDIR"; exit 1; }
release() { # release <version> <file>: the generator's --release input
  local v=$1 n1="orcie-$1.tar.gz" n2="orcie-$1-darwin-arm64" u="https://github.com/automapal/orcie-releases/releases/download/v$1"
  local s; s=$(printf 'a%.0s' $(seq 64))
  printf '{"release":{"tag_name":"v%s","assets":[{"name":"%s","browser_download_url":"%s/%s"},{"name":"%s","browser_download_url":"%s/%s"}]},"sums":{"%s":"%s","%s":"%s"}}\n' \
    "$v" "$n1" "$u" "$n1" "$n2" "$u" "$n2" "$n1" "$s" "$n2" "$s" > "$2"
}
setup() { # a fresh checkout whose page shows 0.0.1, a bare remote and an empty cloud folder
  rm -rf "$t/src" "$t/remote.git" "$t/site" "$t/log"; : > "$t/log"
  mkdir -p "$t/src/site" "$t/src/tools" "$t/site"
  cp "$root/site/index.html" "$t/src/site/"; cp "$root/tools/site-downloads.mjs" "$t/src/tools/"
  release 0.0.1 "$t/old.json"; node "$t/src/tools/site-downloads.mjs" --release "$t/old.json" >/dev/null
  git -C "$t/src" init -q -b main && git -C "$t/src" add -A \
    && git -C "$t/src" -c user.name=t -c user.email=t@t commit -q -m base
  git init -q --bare "$t/remote.git"
}
run() { # run <want exit> <name> <version> <release version> [env...]: runs the step, checks its exit
  local want=$1 name=$2 ver=$3 rel=$4; shift 4
  release "$rel" "$t/rel.json"
  env PATH="$t/bin:$PATH" T_LOG="$t/log" ORCIE_SITE_REMOTE="$t/remote.git" ORCIE_SITE_RELEASE_FILE="$t/rel.json" \
    ORCIE_SITE_DEST="$t/site" ORCIE_SITE_GH="$t/bin/gh" ORCIE_SITE_RSYNC="$t/bin/rsync" \
    GH_HOST=gh.invalid GH_TOKEN=none GH_ENTERPRISE_TOKEN=none GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t "$@" \
    "$here/release-site.sh" "$ver" "$t/src" > "$t/out" 2>&1; local got=$?
  [ "$got" = "$want" ] || { echo "release-site test FAILED: $name (want $want, got $got)"; sed 's/^/  /' "$t/out"; fails=1; }
  grep -q '^gh ' "$t/log" && { echo "release-site test FAILED: $name: gh ran"; fails=1; }
  [ -z "$(git -C "$t/remote.git" for-each-ref)" ] || { echo "release-site test FAILED: $name: something was pushed"; fails=1; }
  return 0
}
check() { # check <name> <command...>: one more thing the case must leave true
  local name=$1; shift
  "$@" >/dev/null || { echo "release-site test FAILED: $name"; sed 's/^/  /' "$t/out" "$t/log"; fails=1; }
}
shows() { grep -qF "<h3 id=\"downloads\">Or download Orcie $2</h3>" "$1"; }

setup; run 0 "a new release" 0.0.2 0.0.2
check "the cloud folder gets the new page" shows "$t/site/index.html" 0.0.2
check "the checkout's page shows it" shows "$t/src/site/index.html" 0.0.2
check "the change is left in the checkout, not committed" bash -c "git -C '$t/src' diff --name-only | grep -qx site/index.html && test \"\$(git -C '$t/src' rev-list --count HEAD)\" = 1"
check "it says commander lands it" grep -qF "commander lands it with the release (no pull request is opened)" "$t/out"
# QA-1 on #845 r2: links are never copied and removed pages are deleted (-rtp, not -a, and --delete).
check "rsync copies no symlinks and deletes removed pages" grep -qF -- "rsync -rtp --delete $t/src/site/ $t/site/" "$t/log"

setup; run 0 "the page already shows the release" 0.0.1 0.0.1
check "it is still deployed" shows "$t/site/index.html" 0.0.1

setup; run 1 "GitHub's latest isn't this release yet" 0.0.3 0.0.2
check "nothing deployed" test ! -e "$t/site/index.html"

# #845 r2 (commander): an unset ORCIE_SITE_DEST (no cloud folder set up yet) is a note, so the release still exits 0.
setup; run 0 "no ORCIE_SITE_DEST" 0.0.2 0.0.2 ORCIE_SITE_DEST=
check "it says so in a note" grep -qF "note: ORCIE_SITE_DEST is not set" "$t/out"
check "nothing deployed" bash -c "! grep -q '^rsync ' '$t/log'"

setup; run 1 "ORCIE_SITE_DEST isn't a folder" 0.0.2 0.0.2 ORCIE_SITE_DEST="$t/nowhere/site"
# --delete empties the folder it is given, so a DEST that isn't a folder named site is refused before rsync runs.
mkdir -p "$t/cloud"
setup; run 1 "ORCIE_SITE_DEST isn't named site" 0.0.2 0.0.2 ORCIE_SITE_DEST="$t/cloud"
check "rsync never ran" bash -c "! grep -q '^rsync ' '$t/log'"
setup; run 1 "a host:folder DEST that isn't named site" 0.0.2 0.0.2 ORCIE_SITE_DEST="vm:/opt/orcie/cloud"
check "rsync never ran" bash -c "! grep -q '^rsync ' '$t/log'"
setup; run 0 "a DEST with a trailing slash" 0.0.2 0.0.2 ORCIE_SITE_DEST="$t/site/"
check "it is deployed" shows "$t/site/index.html" 0.0.2
setup; run 1 "the deploy fails" 0.0.2 0.0.2 T_RSYNC_FAIL=1
check "rsync's error, which names the host, isn't printed" bash -c "! grep -q 'vm.internal' '$t/out'"
check "its exit status is" grep -qF "rsync exited 12" "$t/out"

[ "$fails" = 0 ] && echo "release-site tests passed"; exit "$fails"
