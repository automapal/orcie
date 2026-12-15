# Pointing an Orcie at your own cloud (D92 step 2)

Author: automapal-backend-dev-2

By default an install talks to the Automapal cloud, whose address, root key, relay and Google client are pinned in the release. To use
your own cloud and relay, set all of these in the environment of the `orcie` server (and of `orcie` CLI commands that talk to the cloud,
such as Disconnect):

| Variable | Meaning |
|---|---|
| `ORCIE_CLOUD_URL` | the cloud's origin, `https://…` (http only on `127.0.0.1` or `localhost`, for a cloud on the same machine) |
| `ORCIE_CLOUD_ROOT_PUBLIC` | that cloud's root public key (Ed25519, base64url, 43 characters). **Required with the URL**: a URL without its key, or a key without its URL, stops the start |
| `ORCIE_RELAY_URL` | the relay's tunnel endpoint, `https://…`. Without it this install opens no tunnel |
| `ORCIE_GOOGLE_CLIENT_ID` | the Google OAuth client your cloud uses (its ID tokens are checked against it). Default: Automapal's |

The cloud's signed statements must carry `iss` equal to `ORCIE_CLOUD_URL` (its public origin). Test login and `ORCIE_TEST_LOCAL_CLOUD`
can't be combined with these.

Not yet overridable: the name domain (`user.orcie.automapal.com`, a constant in `@orcie/contract`).

This is an operator's explicit choice, not a secret: nothing here weakens the default install, whose root key stays pinned in the release.
