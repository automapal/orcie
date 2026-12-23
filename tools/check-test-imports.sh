#!/bin/sh
# #680 step 3 [automapal-orcie-fe-2]: a server test may only import from its own group's folder and the package's test-support,
# so each folder's tests stay a target that runs on its own (tools/test-target.sh).
#   A test in a leaf folder (packages/server/src/<leaf>/x.test.ts): that folder and its subfolders.
#   A test in the flat packages/server/test/: packages/server/test (not its group folders) and packages/server/src.
#   A test in a group folder (packages/server/test/<group>/x.test.ts, #680 step 4): that folder and packages/server/src.
#   Everywhere: packages/server/test-support/ (the shared fixtures), and package names (@orcie/contract, node:fs, vitest...)
#   but not a deep import into another package's test/ folder.
# Today's exceptions (a test reaching into packages/agent/src and the like) are listed in tools/check-test-imports.allow as
# "<test file> <import as written>  # why"; an entry that no longer matches an import fails too, so the list only shrinks.
# Usage: tools/check-test-imports.sh   (run inside the git checkout; prints each refused import as file: "import")
set -eu
allow=${ORCIE_TEST_IMPORTS_ALLOW:-tools/check-test-imports.allow}
files=$(git ls-files -- 'packages/server/*.test.ts' 'packages/server/*.test.tsx')
[ -n "$files" ] || exit 0
# One line per import: <file><TAB><specifier>. Covers `from "x"` (import and export), `import "x"` and `import("x")`.
# shellcheck disable=SC2086 # the tracked names have no spaces (git ls-files)
grep -oHE "(^|[^[:alnum:]_.])(from|import)[[:space:]]*\(?[[:space:]]*[\"'][^\"']+[\"']" $files /dev/null \
  | sed -E "s/^([^:]+):.*[\"']([^\"']+)[\"']\$/\1	\2/" \
  | sort -u \
  | awk -F '\t' -v allow="$allow" '
    function norm(p,   n, i, parts, out, k) {
      n = split(p, parts, "/"); k = 0
      for (i = 1; i <= n; i++) {
        if (parts[i] == "" || parts[i] == ".") continue
        if (parts[i] == "..") { if (k > 0 && out[k] != "..") k--; else out[++k] = ".."; continue }
        out[++k] = parts[i]
      }
      p = ""; for (i = 1; i <= k; i++) p = p (i > 1 ? "/" : "") out[i]
      return p
    }
    function under(p, dir) { return p == dir || index(p, dir "/") == 1 }
    BEGIN {
      while ((getline line < allow) > 0) {
        sub(/#.*/, "", line); gsub(/^[ \t]+|[ \t]+$/, "", line)
        if (line == "") continue
        split(line, a, /[ \t]+/); key = a[1] "\t" a[2]; allowed[key] = 1; used[key] = 0
      }
      bad = 0
    }
    {
      file = $1; spec = $2; dir = file; sub(/\/[^\/]*$/, "", dir)
      if (spec !~ /^\./) {
        if (spec ~ /^@orcie\/[^\/]+\/(.*\/)?test(-support)?(\/|$)/) why = "another package'"'"'s tests"
        else next
      } else {
        to = norm(dir "/" spec)
        if (under(to, "packages/server/test-support")) next
        flat = dir == "packages/server/test"; group = index(dir, "packages/server/test/") == 1
        if (flat && under(to, "packages/server/src")) next
        if (flat && to ~ /^packages\/server\/test\/[^\/]+$/) next
        if (flat && under(to, "packages/server/test")) why = "in a group folder of packages/server/test (" to ")"
        else if (group && (under(to, dir) || under(to, "packages/server/src"))) next
        else if (!flat && !group && under(to, dir)) next
        else why = "outside " (flat ? "packages/server/src and test" : group ? dir " and packages/server/src" : dir) " (" to ")"
      }
      key = file "\t" spec
      if (key in allowed) { used[key] = 1; next }
      printf "%s: \"%s\" is %s\n", file, spec, why; bad = 1
    }
    END {
      for (key in used) if (!used[key]) { split(key, k, "\t"); printf "%s: the allow entry \"%s\" matches no import any more; remove it from %s\n", k[1], k[2], allow; bad = 1 }
      if (bad) {
        print "A server test may import only from its own folder and packages/server/test-support (#680). Move the shared code to test-support, import the package by name, or (for an existing case) list it in " allow "."
        exit 1
      }
    }' >&2
