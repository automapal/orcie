# D139(b): the release mirror

Author: automapal-backend-dev. Decided by the commander, with the lead's two rules: a mirror is only a transport, and serving
downloads (egress) needs the owner's approval before the first upload.

## Serving (cloud)

The cloud serves `/releases/*` from `ORCIE_CLOUD_RELEASES_DIR` (`packages/cloud/src/releases.ts`). It is read-only (GET and
HEAD), has no listing, serves only names in the layout below, and never follows a symlink. It sends Content-Length and
answers single-range requests.

```
/releases/LATEST
/releases/<X.Y.Z>/orcie-<X.Y.Z>-<linux|darwin>-<x64|arm64>   the single binaries
/releases/<X.Y.Z>/SHA256SUMS             the single binaries install.sh may fetch
/releases/<X.Y.Z>/SHA256SUMS.sig         ed25519 over SHA256SUMS, by the release key
```

#643 step 5: releases no longer carry Node, and install.sh no longer fetches the package (`orcie-<X.Y.Z>.tar.gz`). #1207: the
package and its `.sha256` are still published and listed in SHA256SUMS, because an install.sh from 0.1.302 or older refuses a
release whose list doesn't name it before it looks for the binary (0.1.303, published without it, couldn't be reached by them).
Releases published before step 5 keep `/releases/node/v<A.B.C>/` on the mirror, so their own install.sh still works. [automapal-orcie-be-4]

`/releases/install.sh` is the newest release's installer, so a China install can start without GitHub:
`curl -fsSL https://orcie.automapal.com/releases/install.sh | ORCIE_MIRROR=automapal sh`.

**Download budget (QA-2 on 23204e73):** per client address, 500 MB an hour (about ten installs with Node); for the whole
mirror, 20 GB an hour. Past either, 429 with Retry-After. A range counts its own length; HEAD counts nothing. This bounds the
egress the owner pays for, and stops downloads crowding out sign-in on the same VM.

The Node folder (older releases only) keeps nodejs.org's `v`, so a copy of `https://nodejs.org/dist/v<A.B.C>/` could be placed there unchanged.

## Installing (install.sh)

- **When the mirror is used:** with `ORCIE_MIRROR=automapal`, or when GitHub doesn't answer within a short timeout and
  `ORCIE_RELEASES` isn't set. A host the owner chose explicitly never switches quietly to the mirror.
- **What is checked:** from the mirror, install.sh first checks `SHA256SUMS.sig` against `RELEASE_PUBKEY`, the release key's
  public half pinned in install.sh. It does this with OpenSSL 3, or with Node.js 22+ if one is already on the machine. It then
  installs only a file whose sha256 that list names: the single binary for the machine (#643 step 5; it carries its own Node). With no pinned key, mirror installs refuse.
- **No going back:** every old release's list stays validly signed, so a mirror could serve an old version with known holes.
  From the mirror, install.sh refuses anything older than the newer of two floors (the lead's rule):
  - **its own release:** `RELEASE_FLOOR`, stamped by `scripts/package-release.sh` (release-brew publishes that copy);
  - **the installed version:** the one the `orcie` launcher runs now, from whichever install folder.
  Versions are compared as numbers. `--allow-downgrade` goes back on purpose and says so.
- **Which install.sh (QA-2's note 1 on 8121fd91, the lead's ruling):** the mirror also serves `/releases/install.sh`, and
  that copy is no safer than the mirror itself. It stays served. The China install docs (docs/publish/INSTALL.md) say plainly
  that the signature protects only an install.sh that pins the real key. install.sh prints `RELEASE_KEY_FP` (SHA256 of the
  key's DER, base64, as ssh writes it; `tools/release-key-fp.sh`) as its first line, and the docs list the same
  fingerprint, so a person can compare the two. The key and its fingerprint are pinned together: sign-release.sh refuses to
  sign while they disagree, and a unit test checks the pair in the source tree.
- **Fix in passing:** a machine with neither curl nor wget used to exit silently. install.sh now says so first.

## Signing (release step)

1. **Key, once (commander, with the owner's OK):** on the Mac, run
   `openssl genpkey -algorithm ed25519 -out release.pem && openssl pkey -in release.pem -pubout`. The private key goes to the
   vault. The public base64 line is pinned as `RELEASE_PUBKEY` in `scripts/install.sh`, in one reviewed commit.
2. **Each release:** run `tools/sign-release.sh <version> <folder with orcie-<version>-<platform>-<arch>> <private-key.pem>` (#643 step 5: the single binaries only, no package and no Node. [automapal-orcie-be-4]).
   The script refuses a key that isn't the pinned one, checks its own
   signature with the pinned key, and only then writes `SHA256SUMS` and `SHA256SUMS.sig`.
3. **Upload (commander):** upload `LATEST` and the version folder to `/var/lib/orcie-cloud/releases`.
