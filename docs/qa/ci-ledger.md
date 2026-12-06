# The Mac CI ledger

The owner asked for faster releases (2026-12-05). The release used to run the full local suite again on a commit that had
just passed it on the same Mac. The lead and QA agreed to reuse such a pass, on these terms.

## The rule

- **What is recorded:** `tools/local-ci.sh` appends its own final pass line to `~/.cache/orcie-ci-passes` (mode 600) when
  it passes with e2e, from a clean tree, on the whole range (no `ORCIE_CI_BASE`). Nobody writes a line by hand.
- **Only Mac runs count:** `tools/ci-ledger.sh record` writes nothing on Linux or inside a container. The macOS-only test
  failures in 0.0.78 are why: the Mac run is the only place those show up.
- **What a line is tied to:** the time, the commit, and the environment: the OS (`uname -srm`), the Node version, and the
  SHA-256 of that commit's `package-lock.json` and `tools/versions.env`.
- **When the release uses it:** `scripts/release-brew.sh` accepts a line only for exactly the commit it releases, recorded
  within 2 hours, with today's environment equal to the recorded one. Otherwise it runs local CI fresh, as before.
- **What is ignored (QA):** the whole file unless it is a plain file (not a link) owned by this user with mode exactly 600;
  any line not in the exact format `local-ci.sh` writes (8 tab-separated fields, a numeric time not in the future, the
  pass line exactly `local CI passed <sha> (with e2e)`).
- **The Docker job always runs fresh**, side by side with the local one. Both pass lines are read by the same
  `tools/check-pass-lines.sh`.
- **Traceable:** the release prints `[local: fresh run]` or `[local: ledger, recorded <time>]`, and writes the same into
  the release commit and the tag.

## Known limit

Any process on the host that runs as the owner's user can write the ledger. Containers cannot. This is accepted because
those processes could equally run the release script itself.
