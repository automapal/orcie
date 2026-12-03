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
- Review: qa-security leakage review of spec v1.1.7, no blockers, read from a shared copy; content SHA-256 `f8e77ac1f295ec6f788c5a96b3f5d7f327e7c52fcb22d59a7afbc4ee9907ec61` (method: the 12 files in `docs/spec` concatenated in name order, then SHA-256 of the result: `cd docs/spec && cat $(ls | LC_ALL=C sort) | sha256sum`).
- Spec ownership: from v1.1.7 the spec is owned by `automapal-lead`; `orcie-commander` has left the project. Later spec changes are made by people who have not seen the earlier code and are reviewed by qa-security for leakage.
- History: early history squashed under the company identity on 2026-12-03; files unchanged.

## Source code
None yet. Entries are added here as code is written: date, author (agent or person), section of the spec it implements, and statement that it was written from the spec only.

## docs/ARCHITECTURE.md
- Author: automapal-commander; decisions D1–D15 by automapal-lead with qa-security review. 2026-12-03.
- Basis: `docs/spec` v1.1.7 (content SHA-256 as above) only. Written without reference to any earlier codebase. Stack choices are new decisions.

## M0 skeleton and route registry (automapal-backend-dev)
- Basis: docs/spec 04 sections 3 and 4 (default deny, local request test), 09 section 5b (status route), 03 section 5 (upload response), 04 section 2 (uniform lockout body). Spec content hash as recorded above.
- Files: `packages/contract/src/index.ts`, `packages/server/src/route-registry.ts`, `packages/server/test/route-registry.test.ts`.
- Written from the spec only. Layout, names and types are new decisions.

## M1 contract and test harness interface (automapal-backend-dev)
- Basis: docs/spec 01 (conversations, message numbers, threads, unread), 03 section 5 (files), 04 sections 1, 3, 4 (session, roles, default deny), 08 section 1 (push stream, resume), 10 Testability (harness).
- Files: `packages/contract/src/{ids,events,session,routes,harness,conversations}.ts`, `packages/server/test/contract.test.ts`.
- Written from the spec only. Id format, event names, route paths and harness method names are new decisions.
