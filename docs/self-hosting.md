# Pointing an Orcie at your own cloud (D92 step 2)

Author: automapal-backend-dev-2

By default an install talks to the Automapal cloud, whose address, root key, relay and Google client are pinned in the release. To use
your own cloud and relay, set all of these in the environment of the `orcie` server (and of `orcie` CLI commands that talk to the cloud,
such as Disconnect):

| Variable | Meaning |
|---|---|
| `ORCIE_CLOUD_URL` | the cloud's origin, `https://…` (http only on `127.0.0.1` or `localhost`, for a cloud on the same machine) |
| `ORCIE_CLOUD_ROOT_PUBLIC` | that cloud's root public key (Ed25519, base64url, 43 characters). **Required with the URL**: one without the other stops the start |
| `ORCIE_NAME_DOMAIN` | the domain instance names live under: an instance named `ana` is `ana.<domain>` (Automapal's: `user.orcie.automapal.com`). **Required with the URL and key**: all three are set or none. Lower-case DNS name, no trailing dot. Give the same value to the relay (`ORCIE_NAME_DOMAIN`) and to the cloud (`ORCIE_CLOUD_NAME_DOMAIN`) |
| `ORCIE_RELAY_URL` | the relay's tunnel endpoint, `https://…`. Without it this install opens no tunnel |
| `ORCIE_GOOGLE_CLIENT_ID` | the Google OAuth client your cloud uses (its ID tokens are checked against it). Default: Automapal's |

The cloud's signed statements must carry `iss` equal to `ORCIE_CLOUD_URL` (its public origin). The cloud side does this from its own
`ORCIE_CLOUD_PUBLIC_ORIGIN`: its key lists, name statements and sign-in assertions all carry that origin, and `tools/cloud-root.mjs` signs the
lists with the same value (`ORCIE_CLOUD_ISSUER`, default the official cloud's). A self-hosted cloud therefore can't sign as the official one. Test login and `ORCIE_TEST_LOCAL_CLOUD`
can't be combined with these.


This is an operator's explicit choice, not a secret: nothing here weakens the default install, whose root key stays pinned in the release.
