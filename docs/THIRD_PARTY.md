# Third-party code

Code in this repository that is not ours keeps its own license. Every folder that holds such code is listed here, with
its name, license and source; `tools/check-content.sh` fails a push that adds a third-party license file or a
non-Apache SPDX header outside these folders.

Format, one line per folder: - `path/to/folder/` — name, license, source

- `packages/browser/seccomp/` — Docker's default seccomp profile (moby/profiles), Apache-2.0, https://github.com/moby/profiles/blob/main/seccomp/default.json; one rule added at the end (Chromium's namespace sandbox), marked with a comment

Installed at image build time, not stored here: `@playwright/mcp` and its `playwright` and `playwright-core` (Apache-2.0), pinned with integrity hashes in `packages/browser/mcp/package-lock.json`; Chromium, Xvfb, x11vnc, xdotool and ImageMagick from Debian.
