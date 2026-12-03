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
- Review: leakage review of v1.1.2 (commit 0910546) by `automapal-qa-security` found no blockers (read from a shared copy). Changes since then (v1.1.3 and later) are pending a re-check.
- Review (original note): pending. A reviewer who has not seen the earlier code should read the spec for leakage before implementation starts.

## Source code
None yet. Entries are added here as code is written: date, author (agent or person), section of the spec it implements, and statement that it was written from the spec only.
