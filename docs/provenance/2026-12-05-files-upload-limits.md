# files/upload-limits (2026-12-05)

- Author: `automapal-commander` (agent), for #83 and #84 (QA's follow-ups on #79), assigned by the lead.
- Sources: this repository only. No external code.
- #84: `uploadBudget` in `packages/server/src/domain/files.ts` counts uploads in progress against `FILE_LIMITS.instanceBytes` as their bytes arrive; `file-disk.ts` takes a `take(n)` claim instead of a fixed `quotaLeft`.
- #83: `refuseUpload` in `server.ts` answers, reads at most `UPLOAD_DRAIN_BYTES` (1 MB) or `UPLOAD_DRAIN_MS` (2 s) more, then destroys the socket. Measured on Node 26.5: the old code was already cut off by Node at about 28 MB, so this makes the bound explicit rather than fixing an observed full read.
- Found while testing: a refused upload's temporary file could be left behind until restart when it was refused before its write stream had opened the file; it is now removed again on the stream's close.
