# Provenance entries, one file per PR

See `docs/PROVENANCE.md` for the purpose and for the entries before 2026-12-05 (PR #44).

Each PR adds one file here, named `YYYY-MM-DD-<branch>.md` (branch with `/` replaced by `-`), with one or more lines in
the usual form:

- YYYY-MM-DD, `agent-name`: what was added, from where (or "Own work, no outside source" / "New code"), with the
  license of any outside code and, for old code, `legacy/import @ 6e5c523` plus the file path.

Never name a personal account, path or host. The full record is `docs/PROVENANCE.md` plus the `YYYY-MM-DD-*.md` files here in name order (this README is not an entry).

`tools/check-provenance.sh` (run by `npm run ci`) enforces this: a commit that adds a line to `docs/PROVENANCE.md` needs
"provenance: correct" in its message, and files here must be named `YYYY-MM-DD-<branch>.md`.
