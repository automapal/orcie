# Third-party code

Code in this repository that is not ours keeps its own license. Every folder that holds such code is listed here, with
its name, license and source; `tools/check-content.sh` fails a push that adds a third-party license file or a
non-Apache SPDX header outside these folders.

Format, one line per folder: - `path/to/folder/` — name, license, source

- `packages/browser/seccomp/` — Docker's default seccomp profile (moby/profiles), Apache-2.0, https://github.com/moby/profiles/blob/main/seccomp/default.json; one rule added at the end (Chromium's namespace sandbox), marked with a comment
- `packages/browser/apparmor/` — Docker's default AppArmor template (moby/profiles/apparmor v0.2.1, as vendored in moby 568f755ebeb1ac9c6a8febbda6cd371ea0a9630b, Docker 29.5.2), Apache-2.0, https://github.com/moby/moby/blob/568f755ebeb1ac9c6a8febbda6cd371ea0a9630b/vendor/github.com/moby/profiles/apparmor/template.go; `moby-template-v0.2.1.go.txt` is that file unchanged, with moby's copyright header; `orcie-browser` is its render with three lines changed (D58)
- `apps/web/public/third-party/novnc/` — noVNC 1.7.0 license texts and notice (the code itself is the npm package `@novnc/novnc@1.7.0`, pinned with its integrity hash in `package-lock.json`, bundled into the lazily loaded `rfb-*.js` web chunk, shipped in the release package under `apps/web/dist/third-party/novnc/`), MPL-2.0 (core/des.js BSD-3-Clause, vendor/pako MIT), https://github.com/novnc/noVNC; one line of `core/util/cursor.js` is changed at build time by `apps/web/vite.config.ts` (see NOTICE.txt there)

Installed at image build time, not stored here: `@playwright/mcp` and its `playwright` and `playwright-core` (Apache-2.0), pinned with integrity hashes in `packages/browser/mcp/package-lock.json`; Chromium, Xvfb, x11vnc, xdotool and ImageMagick from Debian.

Also installed at image build time, not stored here: the static `ffmpeg` binary (FFmpeg 7.0.2, built GPLv3 by johnvansickle.com, repackaged in the `b6.1.1` release of github.com/eugeneware/ffmpeg-static) in the agent images, for `watch-video`. `tools/fetch-ffmpeg.sh` pins it by size and SHA-256 in `tools/versions.env`. FFmpeg's source is at https://ffmpeg.org/ and the build's at https://johnvansickle.com/ffmpeg/.

Built at image build time, not stored here: `whisper-cli` from whisper.cpp 1.9.6 (MIT, https://github.com/ggml-org/whisper.cpp), with its source tarball pinned by size and SHA-256 in `tools/versions.env`. Downloaded by `watch-video` into an agent's own storage on first use, not shipped: the `ggml-base-q5_1.bin` speech model (OpenAI Whisper's weights, MIT, converted by the whisper.cpp project, https://huggingface.co/ggerganov/whisper.cpp), pinned the same way (#196, automapal-orcie-be-4).
