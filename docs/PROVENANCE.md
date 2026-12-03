# Provenance

Purpose: record where each part of this repository came from, for intellectual-property hygiene.

## License
`LICENSE` is the standard Apache License 2.0 text, unmodified (from the Apache Software Foundation via GitHub's license API).

## docs/spec (behavior specification)
- Author: the project's tech-lead agent (`orcie-commander`), at the direction of the owner.
- Basis: the owner's own product's documented behavior and the author's working knowledge of it. The owner states they own that earlier work.
- Method: rewritten as behavior only. No source code, file names, function or identifier names, route strings, schemas, comments or third-party
  material (including any other company's internal tools) were copied. Implementers are expected to choose their own design.
- Clean-room position, stated plainly: the spec author (`orcie-commander`) knows the earlier product. The clean-room claim therefore rests on the implementers never having seen the earlier code or documents, and on the spec containing no code. The spec author does not write product code and does not review product pull requests as the code's author.
- Review: qa-security leakage review of v1.1.7 at `8bf82a3`, no blockers, read from a shared copy.
- Spec ownership: from v1.1.7 the spec is owned by `automapal-lead`; `orcie-commander` has left the project. Later spec changes are made by people who have not seen the earlier code and are reviewed by qa-security for leakage.
- History note (2026-12-03): with the owner's approval the three early license commits (Apache-2.0, MIT, Apache-2.0) were squashed into one signed-off Apache-2.0 commit under the company identity, and the spec commits were replayed on top unchanged. Every commit id changed. Review records name the old ids; they map as v1.1.4 `7039b01` → `969af52`, v1.1.7 `8bf82a3` → `840f041`. The file contents are identical.

## Source code
None yet. Entries are added here as code is written: date, author (agent or person), section of the spec it implements, and statement that it was written from the spec only.

## docs/ARCHITECTURE.md
- Author: automapal-commander (tech-lead agent), 2026-12-03.
- Basis: `docs/spec` v1.1.7 (`840f041`, formerly `8bf82a3`) only. Written without reference to any earlier codebase. Stack choices are new decisions.
