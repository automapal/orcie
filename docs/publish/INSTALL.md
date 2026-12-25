# Installing Orcie

Author: automapal-backend-dev-2. Every command below is one `orcie` itself accepts (`orcie help` lists them). Orcie runs on one
machine you control and listens on `127.0.0.1` only, until you choose otherwise.

## What you need

| | |
|---|---|
| **Node.js** | 22.13 or newer, for npm. Not needed for the installer's single binary (Linux x86_64 and arm64, below). The `orcie` command refuses an older one and says so. |
| **A container engine** | For real agents: Docker Desktop (macOS, Windows), Docker Engine (Linux), or on a Mac Colima or OrbStack. It must be running. `orcie setup` stops with a plain message when it is missing or not running, and never installs anything itself. |
| **An AI account** | Claude, ChatGPT or Gemini, or an OpenRouter key. One is enough. |

No Docker and no AI account yet? `orcie setup --fake` gives a working instance with a scripted echo agent, to try it out.

## Install with npm (macOS, Linux, Windows)

```sh
npm install -g @automapal/orcie
orcie setup
```

`orcie setup` asks for a port (default 8088), signs you in to your AI provider, builds the agent image, starts the server and
prints the local address with a one-time sign-in link. It is safe to run again. Options: `--fake`, `--docker`, `--yes`, `--port=N`.
`orcie version` shows which release you have.

The package has no dependencies and runs no install scripts.

### macOS

npm works as above. With Homebrew you can use the cask instead; both ship the same release:

```sh
brew install --cask automapal/tap/orcie
orcie setup
```

To keep Orcie running across logins: `orcie autostart on` (a LaunchAgent; `off` and `status` do what they say).

### Linux

npm works as above, with Docker Engine running and usable by your user. Or use the installer, which needs no Node.js on
x86_64 and arm64: from a release that has them, it installs a single `orcie` binary for your machine, with its own Node inside.

```sh
curl -fsSL https://orcie.automapal.com/releases/install.sh | sh
orcie setup
```

It says `Using the single binary for linux-x64` (or `linux-arm64`) and `Node.js: not needed`, puts the binary in
`~/.local/share/automapal-orcie/install` and the `orcie` command in `~/.local/bin`. It checks the download against its sha256 before it writes
anything. To check the binary yourself first:

```sh
rel=https://github.com/automapal/orcie-releases/releases
v=$(curl -fsSL $rel/latest/download/LATEST)
a=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
cd "$(mktemp -d "$HOME/orcie-check.XXXXXX")"      # not /tmp, which may not allow running programs
curl -fsSLO $rel/download/v$v/orcie-$v-linux-$a
curl -fsSLO $rel/download/v$v/orcie-$v-linux-$a.sha256
sha256sum -c orcie-$v-linux-$a.sha256       # must say: OK
chmod +x orcie-$v-linux-$a && ./orcie-$v-linux-$a --version
```

From the mirror, it uses a binary only when the release's signed checksum list names it. The installer gets the package and
Node.js instead, as before, when you set `ORCIE_NO_BINARY=1` or when a release has no binary for your machine. On macOS the
installer still uses the package.
<!-- [automapal-orcie-be-4] -->

**The package is deprecated.** The release package (`orcie-<version>.tar.gz`), which the installer uses when it can't use a
single binary, is being retired in favour of the binary. Releases keep making it until single binaries cover every machine
the installer supports, macOS included, and for at least three releases after that. The release notes name the last release
that makes it before it stops. Releases already made keep theirs, so `--version` installs of them keep working. An install that
uses the package says why, and says the package is going.
<!-- [automapal-orcie-be-4] -->

`orcie autostart on` starts Orcie at login with a
systemd user unit. Whether it also runs while you are logged out (`loginctl enable-linger`) is your choice: Orcie prints the
command and does not run it.

### Mainland China (where GitHub can't be reached)

The installer falls back to the Orcie mirror when GitHub doesn't answer, or uses it when asked:

```sh
curl -fsSL https://orcie.automapal.com/releases/install.sh | ORCIE_MIRROR=automapal sh
```

From the mirror, the installer installs only what the release's checksum list names, and only if that list is signed by
the Orcie release key pinned inside `install.sh`. It also refuses a version older than its own release or the one already
installed, unless you pass `--allow-downgrade`.

**What that does and doesn't protect.** The signature check guards against a mirror (or anyone between you and it) swapping
the download. It can't vouch for the `install.sh` you fetched from that same mirror, because whoever could swap the download
could swap the script too. Its first line of output names the key it pins:

```
Orcie installer 0.1.110, release key SHA256:<fingerprint>
```

Compare that with the fingerprint below, which you've read here and not from the mirror. Better still, run an `install.sh`
you got another way: from GitHub, from Homebrew, or from an earlier Orcie (`orcie upgrade`).

Orcie release key: `SHA256:vYbibmD9o+3NTl1ZX0Hpi2PJNlYHL7R/XyOGpYx3mj0` (ed25519; `tools/release-key-fp.sh` prints it from the key pinned in `install.sh`).

### Windows 10 and 11

Prerequisites:

1. **Docker Desktop with the WSL 2 backend**, started (it runs until you quit it). Orcie runs every agent in a container there.
2. **Node.js 22.13 or newer.**

Then, in PowerShell:

```powershell
npm install -g @automapal/orcie
orcie setup
```

Your data is in `%LOCALAPPDATA%\Orcie\data` and the server key in `%LOCALAPPDATA%\Orcie\config`, only readable by you.
`orcie autostart on` adds a Task Scheduler task that runs at your logon, with no elevation. Host agents and server mode are for
macOS and Linux; on Windows every agent runs in a container. Keep a custom data folder short, or turn on long paths: see
[docs/windows.md](windows.md).

## A team Orcie on a Linux server

For an Ubuntu 22.04 or 24.04 or Debian 12 box (x86_64 or arm64) with no desktop, as a system service. Docker comes from the
distribution's packages. The program folder must be owned by root and not sit under `/home` or `/root`, and `sudo orcie upgrade` updates it with the
installer, so install with the installer, not with npm. Two commands, over SSH:

```sh
curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh
sudo orcie setup
```

Run as root, the installer puts Orcie in `/opt/orcie` and the command in `/usr/local/bin`, and says so. Plain
`sudo orcie setup` on Linux is the server setup (D147), always headless; `--server` is the same, and `--name=<name>`
and `--port=<port>` (default 8088) are optional. To check the release yourself
before anything runs, get it, check it, and run the `install.sh` inside it instead:

```sh
rel=https://github.com/automapal/orcie-releases/releases
v=$(curl -fsSL $rel/latest/download/LATEST)
cd "$(mktemp -d)"
curl -fsSLO $rel/download/v$v/orcie-$v.tar.gz
curl -fsSLO $rel/download/v$v/orcie-$v.tar.gz.sha256
sha256sum -c orcie-$v.tar.gz.sha256        # must say: OK
tar -xzf orcie-$v.tar.gz
sudo sh orcie-$v/install.sh --version $v
sudo orcie setup
```

The installer downloads that release again and checks it against the same sha256 before it writes anything. When the release
has a single binary for the box (x86_64 or arm64) it installs that and needs no Node.js; otherwise it uses your Node.js 22.13 or
newer (or puts the official build in Orcie's own folder, never system-wide). Either way it links `orcie` into `/usr/local/bin`. If Docker is not running it shows the exact `apt-get` command that would install Docker (`docker.io`) and asks
first; answer no and install Docker your own way. (Adding `--yes` to the installer answers that question yes for you.)

Run it once over SSH. It creates the system user `orcie` (no login shell, no sudo; it is added to the `docker` group, which is
root-equivalent on that machine), keeps the data and the server key in separate folders under `/var/lib/orcie`, writes
`/etc/systemd/system/orcie.service` and starts it. The listener stays on `127.0.0.1`: reach it with `ssh -L` or a public name,
never a public port. Sign-in to your AI provider uses a device code or a pasted code, so no browser is needed on the box.

Afterwards run commands with `sudo orcie <command>` (`status`, `logs`, `doctor`, `signin`, `provider signin <p>`, `up`, `down`,
`restart`). A `sudo orcie setup ...` run again is safe: it only changes what differs and leaves the service running.

## Open Orcie from a phone or another computer

By default Orcie answers only on the machine it runs on. For a public address through a tunnel: `orcie public on <name>`
(`off`, `status` and `link` do what they say). It needs the owner's two-step sign-in first. Linking this Orcie to your Google
account and choosing a name is done in Settings, under "Automapal cloud"; [BETA.md](BETA.md) walks through it.

## Update

```sh
orcie update --check     # is there a newer version?
orcie update             # install it
```

What `orcie update` does depends on how you installed:

| Installed with | What happens |
|---|---|
| npm | Installs the newest version with npm (it checks the registry's integrity hash), refuses a downgrade, restarts Orcie once no agent is working, and checks that it came up. If it did not, it puts the previous version back and says so. Your data is kept. |
| Homebrew | Runs `brew upgrade --cask orcie`. |
| A server install | Prints `sudo orcie upgrade`, which runs the installer of the release already on the box (it downloads the newest release, checks it) and restarts the service. |
| A source checkout | Prints `git pull && ./orcie up`. |

A daily check shows a notice and a line in `orcie status` when a newer version exists. Nothing installs by itself.

## Uninstall

1. If you turned it on: `orcie autostart off`, so nothing starts Orcie again behind your back.
2. `orcie uninstall`. It runs in a terminal and asks before every step, so you can keep any part:
   1. stop Orcie and remove this install's agent containers, networks and volumes;
   2. remove Orcie's images;
   3. delete the data folder (conversations, agents' files and memory, your AI sign-ins and two-step sign-in), which needs you
      to type the folder's name because it cannot be undone;
   4. the server key is never deleted: every Orcie on the machine shares it. It says where it is, to delete by hand.
3. Remove the command itself: `npm uninstall -g orcie`, or `brew uninstall --cask automapal/tap/orcie`.

On a server install: `sudo orcie uninstall --server`.

`orcie reset` goes further: it removes **everything** (agents, the vault, sign-ins, two-step, your cloud name, the VM) so you
can start over. Use `orcie uninstall` unless that is what you want.

## From source

For development, or to read what you run:

```sh
git clone <this repository> orcie && cd orcie
npm install
npm run setup -- --fake
```

[RUNNING.md](RUNNING.md) covers the checkout's commands (`npm run status`, `up`, `down`, `signin`).
