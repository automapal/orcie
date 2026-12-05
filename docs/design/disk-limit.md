# Per-agent disk limit (GAPS, Agents)

Decided with the lead in the room on 2026-12-05. Code: `packages/server/src/adapters/agent-disks.ts`, wired in
`docker-runtime.ts` (`ensure`, the browser sidecar) and `agent-containers.ts`.

## What it does

- Each agent's `/data` is a sparse ext4 image, `<dataDir>/disks/<id>-data.disk` (20 GB by default), and its browser profile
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

## Not done yet

- Per-agent sizes and the limit in Profile (10, 20 and 40 GB presets): the size is install-wide for now.
- Checked on Colima (macOS, arm64) only; Linux and Docker Desktop need a run.
