# Running Orcie locally

Prerequisites: Node.js 22 or newer and git. For real agents also Docker (running) and the Claude command-line tool
(`npm install -g @anthropic-ai/claude-code`). Setup checks all of this, tells you what is missing and never installs anything.

```
npm install
npm run setup            # real agents: asks for a port, signs you in to Claude, builds the image, starts the server
npm run setup -- --fake  # no Docker, no AI account: a scripted echo provider, for trying it out and for CI
```

Setup is safe to re-run. It ends by printing the local address (loopback only, port 8088 by default) and a one-time sign-in link.

| Command | What it does |
|---|---|
| `npm run status` | running or stopped, address, mode, release, signed-in providers |
| `npm run up` | starts the server in the background from this checkout |
| `npm run down` | stops the server and the agent containers (agent storage and conversations are kept) |
| `npm run signin` | prints a fresh one-time sign-in link |
| `./orcie 2fa-reset` | lost phone: removes the owner's two-factor sign-in and signs the owner out everywhere |
| `npm run provider -- list` / `signin claude [--paste]` / `remove claude` | manage the AI login. If the Claude tool's output holds no token we recognise, you are asked to paste it (not shown, not logged); `--paste` skips the tool and asks straight away |

Settings and data live in `.data/local` (override with `ORCIE_DATA_DIR`): `settings.json`, the database, one folder per agent,
`credentials/` (one file per token, mode 600), `server.log`. Containers are named `orcie-<workspace>-<agent>`.

## Owner two-factor sign-in (2FA)

- **Turning it on:** set it up from the web app (an authenticator app scans a QR code; you get 10 recovery codes once). From then on every
  owner session must pass a 6-digit code or a recovery code; there is no switch to turn it off again in the product.
  `ORCIE_REQUIRE_2FA=1` requires it from the first sign-in, before anything is set up.
- **Too many wrong codes:** verification locks for 15 minutes (5 failures for the account or one session, 10 from one address), even
  for a correct code or a recovery code, and the lock survives a restart.
- **The server key:** a random key in `~/Library/Application Support/automapal-orcie/server.key` (macOS) or
  `${XDG_CONFIG_HOME:-~/.config}/automapal-orcie/server.key` (Linux), mode 600, outside the data folder so a backup of the data
  alone does not carry it. `ORCIE_SERVER_KEY` (32 bytes, base64) replaces the file. It encrypts the authenticator secret; recovery
  codes are stored only as keyed hashes. If the key is lost or replaced, the server cannot check codes and says so; it never
  falls back to "no 2FA". Run `./orcie 2fa-reset`.
- **What `2fa-reset` trusts:** it needs a request from this machine and the service token in the data folder. So **anyone who can
  read the service token on this machine can remove 2FA.** That is acceptable for your own computer; protect the data folder like
  the machine itself. It is the only way to remove 2FA, also in public mode, and every reset is written to the audit log.

## People and Google sign-in

- **Who is who:** you, the owner, sign in with the one-time link (`./orcie signin`). Everyone else signs in with Google and starts
  **pending**: they see only a waiting screen until you approve them on the People screen. You can disable someone there; that
  signs them out and cuts their live connection at once. The Sessions screen lists every sign-in and lets you end any of them.
- **Your own Google sign-in client:** each install uses its own OAuth client, so nobody else is involved.
  1. In the Google Cloud console, create a project, then an "OAuth client ID" of type "Web application".
  2. Under "Authorized redirect URIs", add the address shown in Orcie's Settings (for a local install it is
     `http://127.0.0.1:<port>/api/auth/google/callback`).
  3. Paste the client ID and client secret into Settings. The secret is stored in the data folder's credential store and is never
     shown again.
- **Linking your own Google account:** in Settings, "Link my Google account" binds your Google account to the owner. After that,
  a Google sign-in as that account is you, and still asks for your 2FA code. Unlinking is in the same place.
- `ORCIE_OWNER_EMAIL` (optional, for setups without a screen): the first Google sign-in with that verified email becomes the
  owner. Accounts are bound by Google's account id, not by email, so a different account with the same email is refused.

