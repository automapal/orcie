# Per-agent disk limit (GAPS, Agents)

Decided with the lead in the room on 2026-12-05. Code: `packages/server/src/adapters/agent-disks.ts`, wired in
`docker-runtime.ts` (`ensure`, the browser sidecar) and `agent-containers.ts`.

## What it does

- Each agent's `/data` is a sparse ext4 image, `<dataDir>/disks/<id>-data.disk` (40 GB by default since 2027-01-02, owner; was 20), and its browser profile
  `/browser` is another, `<id>-browser.disk` (2 GB). Writes past the size fail with ENOSPC from the filesystem itself; the image
  file on the host never grows past its size, and only what is written takes space.
- The image is attached to a loop device in the Docker engine's kernel and mounted through a local volume
  (`type=ext4, device=/dev/loopN`) labelled with the install's workspace (D34). Docker's local driver can't loop-mount a file
  (`o=loop` is refused), so a one-shot privileged helper attaches it.
- On by default when agents run in containers; `ORCIE_DISK_LIMIT=0` turns it off (bind-mounted folders, as before).
  `ORCIE_DISK_GB` and `ORCIE_BROWSER_DISK_GB` change the defaults (1 to 2000).

## The privileged helper (lead's conditions)

- Mounts only `<dataDir>/disks` (at `/disks`) and the engine's `/dev`; never `agents/`, which holds files the agents control.
- Runs argv arrays, no shell, and only `losetup -j`, `losetup -f --show`, `losetup -d`, `losetup -c`, `e2fsck -p` (before every
  attach) and, for growth, `e2fsck -f -p` (only when no running container has the volume, asked of the engine) and `resize2fs`.
- Its image is the agent's (or browser's) own, pinned by id (`sha256:...`), so it is never pulled.
- Its only outside input is the agent id, validated (`isValidId`, no `..`). Only the start path calls it; there is no route.
- Audited: `disk.attach`, `disk.resize`, `disk.migrate`, with the agent id only.

## Unprivileged steps

Formatting (`mkfs.ext4`, owned by the container's user), the one-time copy from the old folder (`cp -a --no-dereference`, the
folder mounted read-only, then a manifest check of files by size and everything else by type) and the lay-off archive (`tar`
from the volume mounted read-only) run in containers with no network, no capabilities and the agent's user. The server never
reads a host path the agent controls.

## Upgrades and restarts

- An agent container made before the limit has no `com.automapal.orcie.disk` label, so it is recreated once; its folder is copied
  onto the new disk and kept as it was (a backup until the owner removes it).
- After the engine restarts, the loop device is gone: the next start checks the filesystem, attaches it again and replaces the
  volume when the device changed.
- A larger size grows the disk in place (online if the agent is running). Shrinking is not offered yet.

## Per-agent size (Profile)

- `PUT /api/agents/:id/resources {diskGb: 10 | 20 | 40}`, on its own (any other field with it is refused, so nothing is half
  applied). The view's `resources` has `diskGb`, `browserDiskGb` (browser on) and `diskUsedGb` (from `df` in the running
  container, read in the background at most once a minute). None of them when the limit is off.
- Growing is live: `ensure` with the larger size (`losetup -c`, online `resize2fs`).
- Shrinking: refused with `disk_too_small` when what is in use plus 1 GB doesn't fit, and `disk_shrink_needs_stop` while the
  agent works. Otherwise the container is removed, the helper runs `e2fsck -f` and `resize2fs <dev> <N>G` on the unmounted
  disk, detaches it, and the file is shortened in the engine; then the container starts again. A turn's start waits for the
  shrink. If resize2fs says the files don't fit, `disk_too_small` and the old size; any other failure `disk_resize_failed`.
- The size is stored per agent (`agents.disk_gb`, NULL = the install's default) and used by every later start.

## Almost full (#194)

- `diskAlmostFull` (contract): the last reading is 90% (`DISK_ALMOST_FULL`) of `diskGb` or more. Unknown size or use is never
  almost full.
- The agent: an ordinary turn (not a member or restricted one) starts with
  `[Your disk (/data) is almost full: 18.4 of 20 GB used. Writes there fail with "No space left on device" once it is full.
  Delete what you no longer need (caches, build output, old downloads), or ask the owner for a larger disk (Profile, Resources).]`
  ("is full" at 100%). The router reads the size and the background reading through `diskSpace`; a turn never waits on
  `docker exec`. When the disk is full the agent's tools see ENOSPC as usual; the note is how it knows why and what to do.
- The owner: the DM header's resources line ends "19 of 20 GB disk used, almost full"; Resources has the use bar.
- Tests: `packages/server/test/agent/disk-full-note.test.ts`, `apps/web/test/agents/agent-info.test.ts`.

## Not done yet

- Checked on Colima (macOS, arm64) only; Docker Desktop needs a run. Linux: `setup --server` leaves the limit on, and sets `ORCIE_DISK_LIMIT=0` in the env file (with a note) when the box has no loop device support or Docker is rootless (#194). A real run on an Ubuntu/Debian VM is still needed: `ORCIE_DISK_DOCKER=1 ORCIE_DISK_IMAGE=<agent image> npx vitest run agent-disks.docker.test.ts`, then one agent start and a `dd` fill to ENOSPC.
- The Linux walk is `docs/walks/194-linux-disk.md`, with `packages/server/test/agent/agent-disks-linux.docker.test.ts` (skips itself where loop mounts cannot work).
