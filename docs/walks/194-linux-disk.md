# Walk #194: the per-agent disk limit on a Linux `setup --server` box

[automapal-orcie-be] For the commander. Needs a real Linux box (not a container, not rootless Docker) with `sudo`, a loop device
(`/dev/loop-control`) and a node/npm install of Orcie. Design: `docs/design/disk-limit.md`. Preflight code: `diskLimitUnsupported`
in `packages/server/src/cli/server-install.ts` (316eab5a3). Record who ran each step, the exact text, and pass/fail/skip. Never
paste tokens.

## 0. The automatic part (one command, skips itself where loop mounts can't work)
```
cd <repo> && ORCIE_DISK_DOCKER=1 ORCIE_DISK_IMAGE=<a local agent image, e.g. the one `docker images` shows for orcie-agent> \
  npx vitest run packages/server/test/agent/agent-disks-linux.docker.test.ts packages/server/test/agent/agent-disks.docker.test.ts
```
Pass: 3 + 6 tests pass. Where loop mounts can't work (no `/dev/loop-control`, rootless Docker, or `docker info` failing) both
files report skipped, not failed, and print `agent-disks-linux: skipped: <reason>` and `agent-disks: skipped: <reason>` on
stderr; then do steps 1-2 and write the reason down. On a Mac only the Linux file skips ("not Linux"). The tests cover steps 3-5
below on a bare disk; steps 3-5 here check it again through the real server and a real agent.

## 1. Preflight says the right thing
1. `sudo orcie setup --server` on a normal box. Pass: no "per-agent disk limits are off" note; `/etc/orcie/server.env` (the env
   file it prints) has no `ORCIE_DISK_LIMIT=0`.
2. Where it can't work (rootless Docker, or `sudo modprobe -r loop` / a kernel without it): setup prints
   `Note: per-agent disk limits are off: <why> Agents share the data folder's space.`, and the env file has `ORCIE_DISK_LIMIT=0`.
   Agents still start. Fix it and run setup again: the note is gone and the line is removed.

## 2. Sizes: 20 GB /data, 2 GB browser (box from 1.1)
Hire or pick an agent `A` with a browser. Send it a message so its container starts. Then, with `ID` = its id and `DD` = the
server's data folder (from the env file, `ORCIE_DATA_DIR`):
- `ls -ls $DD/disks/` shows `ID-data.disk` with apparent size 20 GB (`ls -l`) and a much smaller used size (first column), and
  `ID-browser.disk` at 2 GB. Pass: both exist, sparse.
- `docker exec <A's container> df -h /data /browser`: `/data` about 20 G, `/browser` about 2 G, both `ext4`
  (`docker exec ... grep -E ' /(data|browser) ' /proc/mounts`: `/browser` has `nosuid,nodev`).
- `losetup -a` lists both files.

## 3. A full disk stops only that agent
1. Hire a second agent `B`. Tell `A`: "run `dd if=/dev/zero of=/data/fill bs=1M count=25000` and tell me the last line". Pass:
   `No space left on device`; `ls -l $DD/disks/A-data.disk` is still 20 GB apparent; `df -h $DD` on the host dropped by about
   20 GB at most, never more.
2. While `A`'s disk is full, tell `B` to write a file and read it back: it works. Tell `A` to reply "ok" (a chat turn with no
   disk write may still need log space; if it fails, note it): the server and the other agents keep running, the Orcie page
   works, and `A` recovers after `rm /data/fill`.
3. Pass: only `A` is affected; `B`, HR and the host (`df -h /`) are not.

## 4. The disk survives a restart (three kinds)
Put a marker in each: `A` writes `echo kept > /data/marker`.
1. `sudo systemctl restart orcie` (the service `setup --server` installed): after it is up, `A` reads `/data/marker`: `kept`.
2. `sudo systemctl restart docker` (the engine restarts, loop devices go away): send `A` a message. Pass: it starts again,
   `losetup -a` shows the files attached again, the marker is still there, and `journalctl -u orcie` shows no `disk.attach`
   failure.
3. Reboot the box: after boot (the service starts by itself) `A` still has the marker, and `ls $DD/disks` is unchanged.

## Report
Per step: pass / fail / skip with the exact line. Post the result as `#194 walk: <steps passed>/<steps>, <failures>` in the room.
A failure in step 2 or 3 is a #194 bug (disk-limit.md "Not done yet"); step 1.2 failing is a preflight bug in
`server-install.ts`.
