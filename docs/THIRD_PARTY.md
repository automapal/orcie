# Third-party code

Code in this repository that is not ours keeps its own license. Every folder that holds such code is listed here, with
its name, license and source; `tools/check-content.sh` fails a push that adds a third-party license file or a
non-Apache SPDX header outside these folders.

Format, one line per folder: - `path/to/folder/` — name, license, source

- `packages/browser/seccomp/` — Docker's default seccomp profile (moby/profiles), Apache-2.0, https://github.com/moby/profiles/blob/main/seccomp/default.json; one rule added at the end (Chromium's namespace sandbox), marked with a comment
- `apps/web/public/third-party/novnc/` — noVNC 1.7.0 license texts and notice (the code itself is the npm package `@novnc/novnc@1.7.0`, pinned with its integrity hash in `package-lock.json`, bundled into the lazily loaded `rfb-*.js` web chunk, shipped in the release package under `apps/web/dist/third-party/novnc/`), MPL-2.0 (core/des.js BSD-3-Clause, vendor/pako MIT), https://github.com/novnc/noVNC; one line of `core/util/cursor.js` is changed at build time by `apps/web/vite.config.ts` (see NOTICE.txt there)

Installed at image build time, not stored here: `@playwright/mcp` and its `playwright` and `playwright-core` (Apache-2.0), pinned with integrity hashes in `packages/browser/mcp/package-lock.json`; Chromium, Xvfb, x11vnc, xdotool and ImageMagick from Debian.
