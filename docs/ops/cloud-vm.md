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
  It also holds `sub-secret` (made once at first start): every instance's view of a person's Google account (`sub`) is
  keyed with it. **Back it up with the database.** If it is lost or made again, every person gets a new `sub` at every
  instance, so each instance treats its owner as a stranger until they are linked again.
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

## The cloud's own host (D74)

- **One origin:** `orcie.automapal.com` points at the VM too (DNS only). The relay sends a request whose Host is exactly
  `orcie.automapal.com` to the cloud on 127.0.0.1, with the visitor's real address in `orcie-client-ip`; the cloud serves
  sign-in, `/approve`, the API and the website there.
- **relay.env:** `ORCIE_RELAY_API_HOST=orcie.automapal.com` and `ORCIE_RELAY_CLOUD=http://127.0.0.1:<the cloud's port>`
  (the relay's signed lookups use it too, never the public name).
- **cloud.env:** `ORCIE_CLOUD_SITE_DIR=/opt/orcie/cloud/site`. Deploy `site/` from main there, read-only to the service,
  next to the code. The cloud reads the folder again within 5 seconds of a change (#845), so a site deploy needs no
  restart; copy files in by rename (rsync does), and a broken read keeps the last good site.
- **Release Mac:** set `ORCIE_SITE_DEST=<vm>:/opt/orcie/cloud/site` (rsync over ssh). `scripts/release-brew.sh` then writes
  the download section for the new version and deploys `site/` there (`tools/release-site.sh`); it exits 1 at the end
  if any of that failed. It opens no pull request (#1002): a changed `site/index.html` is only reported, and commander
  lands it with the release (#271). Until the folder is set up, leave it unset: the release then prints a note, skips
  the deploy and still writes and checks the page. [automapal-orcie-fe] The folder must end in `/site`: the
  deploy (`rsync -rtp --delete`) removes anything else in it, and never copies a symlink; the cloud never serves one
  either. A failed deploy prints only rsync's exit code, so run it by hand to see why. [automapal-orcie-be-2]
- **Fallback:** the Pages project stays deployed. If the VM is down, pointing the record back at Pages restores the website,
  but sign-in stays down until the VM is back.
- **Order:** QA's on-VM checks pass before either record points at the VM.

## Certificates and DNS

- **The certificate:** Let's Encrypt, for both `orcie.automapal.com` and `*.orcie.automapal.com` (a wildcard does not cover
  the bare name; D74). It's issued and renewed through a DNS-01
  challenge on Cloudflare DNS, which is free.
- **The API token:** the challenge needs a Cloudflare API token limited to editing DNS on `automapal.com`. The owner
  creates it and puts it straight into the VM's renewal config, mode 600. It never goes into chat, git or a container.
- **The records:** the `*.orcie.automapal.com` record is DNS-only (grey cloud), pointing at the VM's address. The cloud's
  own address, `orcie.automapal.com`, is the official website, and the cloud's pages are routed there (`cloud-connect.md`).
