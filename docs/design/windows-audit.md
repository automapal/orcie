# Windows audit: server and CLI

Author: automapal-backend-dev-2
Status: audit of `packages/server/src` on main (`2c7a7ac7`), for the owner's npm decision (D121: Windows, Mac and Linux).
Scope: what stops `orcie` running on Windows 10/11 with Docker Desktop (WSL 2 backend), what is merely different, what already works.
Method: read the code and grepped for platform calls; **nothing was run on Windows** (no Windows machine here), so each item is a
reading of the code, ranked by how sure that reading is. First step of any fix is a Windows CI job (see "Order").

Severity: **B** blocker (a feature or the whole start-up fails), **N** needed (works with a worse result or in a common case only),
**m** minor.

## 1. Blockers

| # | Where | What happens on Windows | Fix |
|---|---|---|---|
| B1 | `adapters/file-credentials.ts:40` | `get` refuses a file when `mode & 0o077` is set. Windows reports every file as `0o666`/`0o444`, so **every credential read throws "permissions too open"**: no provider sign-in, no vault key. | A small `fs-private.ts`: `isPrivate(stat)` is the mode test on POSIX and `true` on win32; `makePrivate(path)` is `chmod 600` on POSIX and an ACL reset on win32 (`icacls <file> /inheritance:r /grant:r %USERNAME%:F`). Credentials live under the user's profile, so the inherited ACL is already per-user; the call is defence for a data dir elsewhere. Used by file-credentials, instance-tls-key (`:23`), instance-tls-order (`:88`), server-key, engine.ts (`:192`). |
| B2 | `adapters/docker-runtime.ts:34`, `:342`, `:546`, `agent-disks.ts:78` | `STORAGE_DIR = /^\/[^:,\0\r\n]*$/` requires a leading `/` and forbids `:`. `C:\Users\x\.orcie\data` fails, so **no agent container can be created**. | Keep the strict check for the POSIX form and add the Windows form: `^[A-Za-z]:[\\/][^,\0\r\n]*$` for the bind source only (it is passed with `--mount type=bind,src=…,dst=…`, which is comma-separated, so a colon is safe; the comma ban stays). Reject `..` after splitting on `/` **and** `\`. The destination stays a Linux path (`/data`). Docker Desktop shares `C:\Users` by default; a data dir elsewhere must say so ("share this drive in Docker Desktop → Resources → File sharing"). |
| B3 | `cli/orcie.ts:101-130`, `cli/ops.ts:438-451`, `main.ts:215` | Stop is `SIGTERM`, then `SIGKILL` after a grace period. On Windows `process.kill(pid, "SIGTERM")` ends the process at once (no handler runs), and the server can't be told to finish. Data is safe (SQLite WAL, the lock is taken over when the pid is dead) but in-flight turns and the audit log's last lines are lost, and agent containers aren't stopped by the server. | A loopback stop: the server writes a one-time `control.token` (mode-private file) at start-up and answers `POST /api/_control/stop` on 127.0.0.1 only with that token (same pattern as the CLI's service token used by `twofa-setup-code`). `orcie down` uses it on every OS and falls back to the signal; on win32 it never sends a signal first. |
| B4 | `cli/orcie.ts:113` | The server is started with `spawn(…, { detached: true })`. On Windows that opens a **console window** that stays until the server ends. | Add `windowsHide: true`. On win32 also pass `shell: false` and the absolute `process.execPath`. |
| B5 | `cli/autostart.ts:138-142` | Autostart: macOS (launchd) and Linux (systemd user unit) only; anything else prints "works on macOS and Linux". Start-on-login is part of D121. | Windows: a Task Scheduler task made with `schtasks /Create /SC ONLOGON /TN Orcie /TR "<node> <cli> up" /RL LIMITED /F` (per-user, no admin), removed with `/Delete`. The same `up` entry point. `loginctl enable-linger` has no counterpart; the task runs at logon only, which is the right scope for a desktop. |
| B6 | `cli/engine.ts:78-110`, `cli/vm-harden.ts`, `adapters/colima-vm.ts` | Docker discovery looks in `/Applications`, `~/Applications`, `/opt/homebrew/bin`, `/usr/local/bin`; VM sizing and hardening are Colima/Mac (`colima ssh`, AppArmor profile load). On Windows `docker` is found only if it is already on `PATH`, `engineIo` reports no VM, and `hardenVm` has no engine to talk to. | A `docker-desktop-windows` branch: look for `%ProgramFiles%\Docker\Docker\resources\bin\docker.exe` after `PATH`; start it with `Docker Desktop.exe` when the engine doesn't answer (same wait loop as macOS). Hardening: Docker Desktop's WSL 2 VM is Microsoft's and can't be changed from here, so the browser's AppArmor/seccomp promise (D75, `vm-hardening.md`) **cannot be kept the same way**. Decision for the owner: either the Windows build ships without the agent browser until the sandbox is re-derived for WSL 2, or it runs the browser with the container's own seccomp profile only and says so in Settings. `fleet.ts:137` (the AppArmor probe) must report "not applicable" on win32 rather than fail `orcie doctor`. |

## 2. Needed

| # | Where | Problem | Fix |
|---|---|---|---|
| N1 | `main.ts:160` | `onPath`: `PATH.split(":")` and `startsWith("/")`. On Windows `PATH` is `;`-separated and absolute paths start with `C:\`; `X_OK` is meaningless and bare names need `PATHEXT` (`.exe`, `.cmd`). Used to find `tmux`/`claude` (host agents, which stay Mac/Linux only, but `claude` is wanted for `orcie` sign-in too). | Use `path.delimiter`, `isAbsolute`, and on win32 try each of `PATHEXT`; one shared `findOnPath(name, env)` (cli/engine.ts already has `findCommand`; merge them). |
| N2 | `cli/ops.ts:272`, `:526` | `execFile("npm", …)` fails on Windows: `npm` is `npm.cmd`, and Node refuses to run a `.cmd` without a shell (CVE-2024-27980 hardening). | Resolve `npm.cmd` on win32 and pass `shell: true` **only** for that call with fixed arguments (no user text in the argument list). |
| N3 | `cli/orcie.ts:117`, `:194`, `:230`, `:246` | The server child gets `HOME` and a POSIX `PATH` (`/usr/local/bin:…`). Windows needs `USERPROFILE`, `APPDATA`, `SystemRoot` (without `SystemRoot` Node cannot load sockets/crypto in a child), `TEMP`, and a `PATH` that keeps `System32` and Docker's `bin`. | Build the child env from a per-OS allowlist: on win32 copy `SystemRoot`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `ComSpec`, `PATHEXT`, and `PATH` as is. |
| N4 | `adapters/server-key.ts:9-15`, `cli/orcie.ts:41` | Key folder is `~/.config/automapal-orcie` (XDG, else Library/Application Support on macOS). On Windows that is `C:\Users\x\.config\…`, which works but is not where Windows software keeps secrets, and nothing is restricted. | win32: `%APPDATA%\automapal-orcie` (roaming profile ACL = user only) + `makePrivate`. The "key outside the data folder and the repo" rule is unchanged (`inside()` uses `path.relative`, which is drive-aware and case-insensitive on win32). |
| N5 | `adapters/file-credentials.ts:33`, `file-disk.ts:75`, `cli/engine.ts:203`, `instance-tls-order.ts:88` | Atomic write by `writeFileSync(tmp)` + `renameSync(tmp, file)`. On Windows the rename fails with `EPERM`/`EBUSY` when the target is open (virus scanner, an editor, a concurrent reader), where on POSIX it always succeeds. | `renameWithRetry(tmp, file)`: up to 5 tries over ~250 ms on `EPERM`/`EBUSY`/`EACCES` on win32, then throw. One helper, used at all four sites (and the cloud's `unauth-budget.json` writer in `packages/relay/src/instance-limits.ts`). |
| N6 | `adapters/data-dir-lock.ts:1,54` | The lock is a hard link (`linkSync`) from a private file. NTFS supports it; FAT/exFAT (USB disks) and network shares don't, so a data dir there can't start. `process.kill(pid, 0)` works on Windows. | Catch `ENOSYS`/`EPERM` from `linkSync` and fall back to `open(path, "wx")` + write on win32 (the window where the file exists empty is closed by treating an empty lock as "being written" for a second). Test on a tmpfs without hard links. |
| N7 | `cli/orcie.ts:147`, `cli/ops.ts` (URL opening), `cli/autostart.ts` | "Open this link" only has a `darwin` branch (`open`). | `start ""` via `cmd /c` is shell-parsed; use `rundll32 url.dll,FileProtocolHandler <url>` (no shell) on win32 and `xdg-open` on Linux. The URL is always `http://127.0.0.1:<port>/…` or the cloud's own origin, validated before. |
| N8 | `adapters/docker-runtime.ts:504-507` | Mount-source matching compares `slash(p)` strings (`replace(/\/+$/, "") + "/"`) after `realpathSync`. Docker reports a Windows mount as `/run/desktop/mnt/host/c/<profile folder>/…` or `C:\…` depending on the CLI, so old containers of the same data dir aren't recognised when the namespace changes. | Normalise both sides through one `dockerMountKey(path)`: lower-case drive, `\`→`/`, `/mnt/host/c/`, `/c/` and `C:/` forms all map to `c:/`. Unit-test with the three forms. |
| N9 | `cli/ops.ts:129-135`, `namespaceFor(dataDir)` | The Docker namespace is derived from the real path of the data dir. Windows paths are case-insensitive, so `C:\Users\Ann\x` and `c:\users\ann\x` become two namespaces (two sets of containers, and the second `setup` can't see the first's). | Lower-case the drive and the whole path on win32 before hashing (only when `fs.realpathSync.native` can't give the on-disk casing). |
| N10 | `adapters/http/server.ts:335-337` | Backup export runs `tar -czf out … -C dir .`. Windows 10 1803+ ships bsdtar as `tar.exe`, which accepts these flags; but `out` like `C:\…` is read by GNU tar (Git for Windows' tar first on `PATH`) as `host:file`. | Pass `--force-local` only if `tar --version` says GNU; or avoid `tar` by using the `tar` npm package (already needed by the npm distribution) so the behaviour is the same on all OSes. |

## 3. Minor

- **m1 `main.ts:54-55`, `cli/orcie.ts:192`, `:232`**: `process.getuid()` is undefined on Windows; the code already guards `getuid` in `main.ts` but passes `-1`/`userInfo().uid` (`-1` on Windows) into `autostart` and the install-user check. Harmless; make "no uid" explicit instead of `-1`.
- **m2 `domain/host-agents.ts:24-25`, `:261`**: `~/` expansion and `/usr/bin/env -u …`. Host agents are Mac/Linux only (D121), already gated by `process.platform === "darwin"` in `main.ts:164`; keep the gate and make `orcie` say "host agents need macOS or Linux" in Settings when on win32 instead of hiding the switch silently.
- **m3 `adapters/host-hook.ts:112`**: already splits on `[\\/]`; fine.
- **m4 `cli/server-install.ts`**: `--server` (Ubuntu, systemd, `useradd`, `/etc/…`) is Linux-only by design. Print "server mode is Linux only" on win32 and exit 1 before touching anything.
- **m5 `adapters/http/static-files.ts:55`, `server.ts:1667-1669`**: `real.startsWith(webRoot + sep)` is correct with `sep`, but `realpathSync` can return a different drive-letter case from `webRoot`'s: use `realpathSync.native` for both sides, as `host-hook.ts` already does.
- **m6 Line endings**: shell scripts under `tools/` (`local-ci.sh`, `e2e.sh`, `package-release.sh`) are bash and stay a developer tool; `.gitattributes` must set `*.sh text eol=lf` or a Windows checkout breaks them. For the npm package: `bin` scripts need `#!/usr/bin/env node` and LF; npm creates the `.cmd` shim.
- **m7 Windows paths in the UI/audit text**: `domain/activity.ts:75` shortens paths by splitting on `/`; agents work inside Linux containers so their paths are POSIX; only the host data-dir display needs `\`-aware splitting.
- **m8 Long paths**: the data dir plus `agents/<id>/…` can pass 260 characters under a deep profile. Node uses `\\?\` internally for most calls; Docker bind sources are fine. Documented limit: keep the data dir short, or enable `LongPathsEnabled`.

## 4. Already fine

- All HTTP, WebSocket, TLS, tunnel and relay code (`packages/relay`, `packages/cloud`) is OS-neutral; the instance certificate work (D97(a)) uses Node crypto only, no `openssl` binary.
- `path.join/resolve/relative/isAbsolute` are used for file paths almost everywhere; `inside()` is drive-aware.
- Docker is driven through the `docker` CLI over a pipe (`cliSpawn`), not through `/var/run/docker.sock`, so there's no Unix-socket dependency; the CLI talks to Docker Desktop's named pipe by itself. `docker.exe` is a real executable (no shell needed).
- `sha256` calls are Node `crypto`.
- SQLite is `node:sqlite` (bundled, no native build step), so no compiler is needed on the user's machine.
- Everything in the agent containers (`sh -c`, `getent`, `cat /proc/…`, `tar`) runs **inside Linux containers**, not on the host.

## 5. Order of work (proposal)

1. **Windows CI first** (a GitHub Actions `windows-latest` job: typecheck + the server unit tests that don't need Docker). Today nothing proves any of this; this turns the list above into failing tests. Cost: one workflow file; the e2e stays Mac/Linux.
2. **One `platform` module** (`packages/server/src/adapters/platform.ts`): `isWin`, `isPrivate`, `makePrivate`, `renameWithRetry`, `findOnPath`, `childEnv`, `openUrl`, `dockerMountKey`. B1, N1, N3, N5, N7, N8 become thin changes against it, each with a unit test that runs on all OSes by passing the platform in.
3. **B2 + B6** (Docker on Windows): the part that decides whether the product works at all. Needs a real Windows + Docker Desktop to verify; ask the commander who has one.
4. **B3 + B4 + B5** (stop, hidden window, Task Scheduler) with the `orcie update` / auto-update work of D121 (same CLI files, so one owner).
5. **N2, N4, N6, N9, N10, m-items.**

## 6. Questions for the owner

1. **Browser on Windows (B6):** ship without the agent browser first, or with the container-only sandbox and a visible "weaker isolation than on Mac" line? (The AppArmor profile and the VM hardening in `vm-hardening.md` don't carry over to Docker Desktop's WSL 2 VM.)
2. **Is there a Windows machine** (or a Windows VM) the team can test on? Without one, B2, B3 and B5 stay "reads right" and nothing more.
3. **Data location:** default `%LOCALAPPDATA%\Orcie\data` (per-user, not roamed, outside OneDrive-synced folders), not the install folder? I'd choose that; a data dir inside OneDrive breaks the SQLite WAL.
