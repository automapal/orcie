# D139: China readiness

Author: automapal-backend-dev. Owner priority 2026-12-17 (a demo for users in China), audit on `8f61185a`. The ARCHITECTURE row
holds the lead's rules: a mirror is only a transport, so every download through it is still checked against a hash committed
here or published with the release, and hosting a mirror is the owner's approval first.

- **(a) Email sign-in without Google in the browser:** the cloud calls Identity Platform itself. See the D139(a) section of
  `d137-email-accounts.md`.
- **(b) Release and Node downloads:** `scripts/install.sh` already reads `ORCIE_RELEASES` and `ORCIE_NODE_MIRROR`. Hosting them under
  orcie.automapal.com is the commander's deploy (and the owner's approval if it costs money).
- **(d) Web and site:** they load no Google fonts, CDN or third-party script (audit; nothing to change).

## (c) Image builds through mirrors

`orcie setup` and `orcie up` read four settings from their environment and pass each to every image build as a `--build-arg`.
Unset, the builds are exactly as before. A malformed value stops the builds with a message naming it
(`packages/server/src/cli/mirrors.ts`): only a plain http(s) address, or a registry path, reaches Docker.

| Setting | Build arg | What it replaces | Why it can't change what is installed |
|---|---|---|---|
| `ORCIE_NODE_IMAGE` | `NODE_IMAGE` | Docker Hub's `node:24.22.3-slim` | Must end in `/node:24.22.3-slim`; the build pulls it **by the pinned digest** (`NODE_IMAGE_DIGEST`), so Docker refuses any other image. |
| `ORCIE_NPM_REGISTRY` | `NPM_REGISTRY` | registry.npmjs.org | Every npm install in the images is `npm ci` from a committed lockfile (`packages/agent/image/build-tools`, `packages/agent/image/claude-code`, `packages/browser/mcp`), so npm checks each tarball's sha512. |
| `ORCIE_APT_MIRROR` | `APT_MIRROR` | deb.debian.org and security.debian.org | apt checks Debian's signatures. The value is a mirror base that serves `/debian` and `/debian-security`. Use `http://`: the slim image may not have CA certificates before its first install, and the signatures cover integrity. |
| `ORCIE_PROTOC_BASE` | `PROTOC_BASE` | GitHub's protobuf releases folder | `tools/fetch-protoc.sh` still checks the zip's SHA-256 pin in `tools/versions.env`. |
| `ORCIE_FFMPEG_BASE` | `FFMPEG_BASE` | GitHub's ffmpeg-static releases folder (`eugeneware/ffmpeg-static`) | `tools/fetch-ffmpeg.sh` still checks the download's and the binary's size and SHA-256 pins in `tools/versions.env` (#196, automapal-orcie-be-4). |
| `ORCIE_WHISPER_SRC_BASE` | `WHISPER_SRC_BASE` | GitHub's whisper.cpp tag archives (`ggml-org/whisper.cpp/archive/refs/tags`) | `tools/fetch-whisper-src.sh` still checks the source tarball's size and SHA-256 pins (#196). |
| `ORCIE_WHISPER_BASE` | `WHISPER_BASE` | Hugging Face's `ggerganov/whisper.cpp/resolve/main` (blocked in China) | Written into the image (`/usr/local/share/orcie/whisper-base`). `watch-video` fetches the speech model from it on first use, and checks the model's size and SHA-256 pins before every use (#196). |

Example (a server in China):

```
ORCIE_NODE_IMAGE=<registry mirror>/library/node:24.22.3-slim ORCIE_NPM_REGISTRY=https://<npm mirror> \
ORCIE_APT_MIRROR=http://<debian mirror> ORCIE_PROTOC_BASE=https://<github releases mirror>/protocolbuffers/protobuf/releases/download \
ORCIE_FFMPEG_BASE=https://<github releases mirror>/eugeneware/ffmpeg-static/releases/download \
ORCIE_WHISPER_SRC_BASE=https://<github mirror>/ggml-org/whisper.cpp/archive/refs/tags \
ORCIE_WHISPER_BASE=https://<hugging face mirror>/ggerganov/whisper.cpp/resolve/main \
sudo -E orcie setup
```

`tools/docker-mirrors.sh` runs first in every image stage that uses apt or npm. It rewrites the Debian sources and sets npm's
global registry. With an npm mirror, the agent's own `npm` inside its container uses it too.

The agent image now installs the Claude CLI from its lockfile into `/opt/claude-code`, linked as `/usr/local/bin/claude`. That is the
same version as before (2.1.335 then; 2.1.358 since 2026-12-27). This is a change under `packages/agent`, so it needs the Mac hook run.

Not covered: the Codex and Gemini images' CLI downloads (`tools/fetch-codex.sh`, `tools/fetch-gemini.sh`). Their providers' APIs are
blocked in China anyway, and those builds failing doesn't stop setup.
