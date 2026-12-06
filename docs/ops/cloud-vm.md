# The Orcie Cloud VM (Google Cloud, always free)

Hosting decided by the owner on 2026-12-05. The setup rules here are the lead's ruling of the same day. Billing (2026-12-05, with the owner's OK): billing account `My Billing
Account` is linked to `automapal-orcie`, and a budget `orcie US$1 alert` (US$1, alerts at 50%, 90% and 100% to the billing
admins by email) watches the project. The VM itself is created when the cloud and relay are ready to go live; until then they
are built and tested locally.

## The machine

- **Instance:** one e2-micro VM in a US region (`us-west1`, `us-central1` or `us-east1`), project `automapal-orcie`, with a
  standard persistent disk of 30 GB or less. This is Google's always-free shape.
- **What runs on it:** two services, `orcie-cloud` (`packages/cloud`) and `orcie-relay` (`packages/relay`).
- **Outbound traffic:** 1 GB a month is free. The relay's hard cap is set below that (`cloud-connect.md`, C1 "Traffic cap").

## Users and files

- **Separate users:** `orcie-cloud` and `orcie-relay`. Neither has a login shell, and neither is in the other's group.
- **The cloud's data:** `/var/lib/orcie-cloud`, owned by `orcie-cloud` with mode 700. It holds the SQLite database, the key
  store and the wrapping key, each mode 600. The cloud refuses to start if any of them has group or world access.
- **The relay's data:** `/var/lib/orcie-relay`, owned by `orcie-relay` with mode 700. It holds the Let's Encrypt wildcard
  certificate and key, the key mode 600, and the traffic counter.
- **Config:** `/etc/orcie/cloud.env` and `/etc/orcie/relay.env`, mode 600, each owned by its service's user.
- **Code:** `/opt/orcie/cloud` and `/opt/orcie/relay`, owned by root and read-only to the services.

## The units (`deploy/vm/`)

- **`orcie-cloud.service`:**
  - runs as `orcie-cloud`;
  - listens on 127.0.0.1 only;
  - has no capabilities.
- **`orcie-relay.service`:**
  - runs as `orcie-relay`;
  - gets port 443 through `AmbientCapabilities=CAP_NET_BIND_SERVICE`, never as root;
  - reaches the cloud only through the signed lookup on 127.0.0.1.
- **Both are sandboxed:** `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome` and `PrivateTmp`. `ReadWritePaths` is
  limited to each service's own data folder.
- **Checks:**
  - **In CI:** `tools/check-vm-units.mjs` fails if `User=`, a sandbox line or the capability line is missing or wrong.
    `tools/test-check-vm-units.sh` proves that each rule fails when its line is removed.
  - **On the VM, before go-live (QA):** as `orcie-relay`, try to read the key store, the wrapping key and the cloud's
    data folder, and confirm that all three are refused. Check the modes listed above as well.

## Certificates and DNS

- **The wildcard certificate:** Let's Encrypt, for `*.orcie.automapal.com`. It's issued and renewed through a DNS-01
  challenge on Cloudflare DNS, which is free.
- **The API token:** the challenge needs a Cloudflare API token limited to editing DNS on `automapal.com`. The owner
  creates it and puts it straight into the VM's renewal config, mode 600. It never goes into chat, git or a container.
- **The records:** the `*.orcie.automapal.com` record is DNS-only (grey cloud), pointing at the VM's address. The cloud's
  own address, `orcie.automapal.com`, is the official website, and the cloud's pages are routed there (`cloud-connect.md`).

## The Mac side (the root key and the daily run)

Nothing here is done yet: the root key is a credential, made only with the owner's OK, near go-live.

1. `node tools/cloud-root.mjs init`: makes the root key in `~/Library/Application Support/automapal-cloud/` (mode 600,
   refused inside a git repository) and prints the public key to pin in the release.
2. `node tools/cloud-root.mjs set-wrapping-key <x>`: the value the cloud printed when its wrapping key was made on the VM.
3. `node tools/cloud-root.mjs daily https://orcie.automapal.com`: the first run by hand (signs through day +28, checks the
   cloud's wrapping key, then uploads).
4. The LaunchAgent, which runs `daily` every 6 hours:
   ```sh
   node tools/cloud-root.mjs launchagent https://orcie.automapal.com > ~/Library/LaunchAgents/com.automapal.cloud-root.plist
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.automapal.cloud-root.plist
   ```
   Its log is `daily.log` in the same folder. A failed upload leaves `upload.json` for the next run; since every run signs
   through day +28, a few missed runs are harmless.
