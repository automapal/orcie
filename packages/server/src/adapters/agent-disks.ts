// Size-limited storage for agents and their browsers (GAPS: per-agent disk limit; lead's conditions in the room, 2026-12-05).
//
// A host folder can carry no size limit, so each agent's /data (and its browser's /browser) is a sparse ext4 image file in
// `<dataDir>/disks/`, attached to a loop device in the Docker engine's kernel and mounted through a local volume. Writes past
// the size fail with ENOSPC from the filesystem itself. Docker's local driver can't loop-mount a file (`o=loop` is refused),
// so a one-shot privileged helper attaches it. Its limits (lead):
// - it mounts only `<dataDir>/disks` and `/dev`, never `agents/` (files the agents control, symlinks included);
// - it runs argv arrays, no shell, and only these verbs: `losetup -j`, `losetup -f --show`, `losetup -d`, `losetup -c`,
//   `e2fsck -p` (before every attach) and `resize2fs` (growth only);
// - its image is pinned by id (`sha256:...`, never pulled), and its only argument from outside is a validated id;
// - only the server's start path calls it; there is no route for it.
// Formatting, the copy from the old folder and the archive run in unprivileged containers (no network, no capabilities).
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidId } from "@orcie/contract";
import type { Exec } from "./docker-runtime.js";
import { runProbe } from "./docker-probe.js";

export type DiskKind = "data" | "browser";
export const DISK_DEFAULT_GB: Readonly<Record<DiskKind, number>> = { data: 20, browser: 2 };
export const DISK_MAX_GB = 2000;
/** Where the volume is mounted in the container of each kind. */
export const DISK_MOUNT: Readonly<Record<DiskKind, string>> = { data: "/data", browser: "/browser" };

const DIR = /^\/[^:,\0\r\n]*$/;
const USER = /^\d{1,10}:\d{1,10}$/;
const LOOP = /^\/dev\/loop[0-9]{1,4}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;

export interface DiskEvent { readonly kind: "disk.attach" | "disk.resize" | "disk.migrate"; readonly agentId: string }

export interface DiskSpec {
  readonly agentId: string;
  readonly kind: DiskKind;
  /** `<dataDir>/disks`: holds the image files, and nothing else. */
  readonly dir: string;
  readonly gb: number;
  /** uid:gid the container runs as; the filesystem's root folder belongs to it. */
  readonly user: string;
  /** The local image the helpers run from, resolved to its id (sha256:...) here, so it is never pulled. */
  readonly image: string;
  /** The folder this storage lived in before the limit: copied in once, read-only, when the disk is first made. */
  readonly migrateFrom?: string;
}

export interface Disks {
  /** Makes, checks and attaches the disk; returns the volume to mount. Grows it when `gb` is larger than its size. */
  ensure(spec: DiskSpec): Promise<string>;
  /** Removes the volume and detaches the loop device; the image file stays (a lay-off archive is made from it first). */
  release(agentId: string, kind: DiskKind, dir: string, image: string): Promise<void>;
  /** Packs the disk's files into `outFile` (a .tar.gz in `outDir`), in an unprivileged container with the volume read-only. */
  archive(agentId: string, kind: DiskKind, outDir: string, fileName: string, user: string, image: string): Promise<void>;
  /**
   * Shrinks the disk to `spec.gb` offline: nothing may have its volume mounted (the caller stops the container first). Checks
   * the filesystem (`e2fsck -f`), shrinks it (`resize2fs`), detaches it and shortens the image file; the next `ensure`
   * attaches it again. Throws DiskTooSmall when what is in use doesn't fit; on any failure the image keeps its size.
   */
  shrink(spec: DiskSpec): Promise<void>;
  /** The volume name for this agent's disk of this kind. */
  volume(agentId: string, kind: DiskKind): string;
  /** The image file's path. */
  file(agentId: string, kind: DiskKind, dir: string): string;
}

/** A shrink refused because the files in use don't fit in the new size. */
export class DiskTooSmall extends Error {}

export function createDisks(opts: {
  exec: Exec; workspaceId: string; containerName: (agentId: string) => string; label: string; onEvent?: (e: DiskEvent) => void;
  /** Whether the id is an agent in the database (laid off included). Lead: checked with the format before anything runs. */
  known?: (agentId: string) => boolean;
}): Disks {
  const { exec } = opts;
  const id = (agentId: string) => {
    if (!isValidId(agentId) || agentId.includes("..")) throw new Error("invalid agent id");
    if (opts.known && !opts.known(agentId)) throw new Error("unknown agent");
    return agentId;
  };
  const dirOk = (d: string) => { if (!DIR.test(d) || d.split("/").includes("..")) throw new Error("invalid disk folder"); return d; };
  const fileName = (agentId: string, kind: DiskKind) => `${id(agentId)}-${kind}.disk`;
  const file = (agentId: string, kind: DiskKind, dir: string) => join(dirOk(dir), fileName(agentId, kind));
  const volume = (agentId: string, kind: DiskKind) => `${opts.containerName(id(agentId))}-${kind}-disk`;
  const fail = (r: { stderr: string }, what: string) => new Error(`${what} failed (${r.stderr.trim().split("\n").pop()?.slice(0, 200) ?? ""})`);
  const must = async (argv: string[], what: string) => {
    const r = await exec(argv, undefined, 600_000);
    if (r.code !== 0) throw fail(r, what);
    return r;
  };
  /** #176: a one-shot container, named and labelled, removed when it fails (never left `Created`). */
  const oneShot = (rest: string[], timeoutMs = 600_000) => runProbe((a) => exec(a, undefined, timeoutMs), rest);
  const mustShot = async (rest: string[], what: string) => {
    const r = await oneShot(rest);
    if (r.code !== 0) throw fail(r, what);
    return r;
  };
  const imageId = async (image: string) => {
    const r = await exec(["image", "inspect", "--format", "{{.Id}}", image]);
    const v = r.stdout.trim();
    if (r.code !== 0 || !IMAGE_ID.test(v)) throw new Error("the disk helper's image is not built here");
    return v;
  };
  /** The privileged helper: one verb, argv only, `disks/` at /disks and the engine's /dev. */
  const helper = (img: string, dir: string, argv: string[]) => oneShot([
    "--privileged", "--user", "0:0", "--network", "none", "--label", opts.label,
    "--mount", `type=bind,src=${dirOk(dir)},dst=/disks`, "--mount", "type=bind,src=/dev,dst=/dev",
    "--entrypoint", argv[0]!, "--", img, ...argv.slice(1),
  ]);
  /** An unprivileged one-shot container: no network, no capabilities, the given user. */
  const plain = (img: string, user: string, mounts: string[], argv: string[]) => [
    "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", user, "--label", opts.label,
    ...mounts.flatMap((m) => ["--mount", m]), "--entrypoint", argv[0]!, "--", img, ...argv.slice(1),
  ];
  const loopOf = async (img: string, dir: string, name: string): Promise<string | undefined> => {
    const r = await helper(img, dir, ["losetup", "-j", `/disks/${name}`]);
    if (r.code !== 0) throw new Error("disk check failed (losetup -j)");
    const dev = r.stdout.trim().split("\n")[0]?.split(":")[0]?.trim();
    return dev && LOOP.test(dev) ? dev : undefined;
  };

  return {
    volume, file,
    async ensure(s) {
      id(s.agentId); dirOk(s.dir);
      if (!USER.test(s.user) || s.user.split(":").some((n) => Number(n) === 0)) throw new Error("invalid user");
      if (!Number.isInteger(s.gb) || s.gb < 1 || s.gb > DISK_MAX_GB) throw new Error("invalid disk size");
      const img = await imageId(s.image);
      mkdirSync(s.dir, { recursive: true, mode: 0o700 });
      const name = fileName(s.agentId, s.kind), path = join(s.dir, name), bytes = s.gb * 1024 ** 3;
      const fresh = !existsSync(path);
      // QA (30744ee): the copy from the old folder is owed until one has been checked. The mark is made before the image and
      // removed only after the manifest matches, so a start that failed in between copies again next time. It lives beside
      // disks/, never in it (disks/ holds only images, lead's rule); an image made before this mark existed is never copied over.
      const pendingDir = `${s.dir}-pending`, pending = join(pendingDir, name);
      if (fresh && s.migrateFrom && existsSync(s.migrateFrom)) { mkdirSync(pendingDir, { recursive: true, mode: 0o700 }); writeFileSync(pending, "", { mode: 0o600 }); }
      if (fresh) {
        // Sparse: only what is written takes space on the host. Formatted as the container's user, so its root folder is theirs.
        const fd = openSync(path, "wx", 0o600);
        try { ftruncateSync(fd, bytes); } finally { closeSync(fd); }
        const [uid, gid] = s.user.split(":");
        const r = await oneShot(plain(img, s.user, [`type=bind,src=${s.dir},dst=/disks`], ["mkfs.ext4", "-q", "-m", "0", "-E", `root_owner=${uid}:${gid}`, "-L", `orcie-${s.kind}`, "-F", `/disks/${name}`]), 600_000);
        if (r.code !== 0) { rmSync(path, { force: true }); throw new Error("formatting the disk failed"); }
      }
      let dev = await loopOf(img, s.dir, name);
      if (!dev) {
        // A crash can leave the filesystem dirty: checked before every attach (exit 0 clean, 1 fixed; anything else stops it).
        const fsck = await helper(img, s.dir, ["e2fsck", "-p", `/disks/${name}`]);
        if (fsck.code > 1) throw new Error("the agent's disk needs a manual check (e2fsck found problems it could not fix)");
        const a = await helper(img, s.dir, ["losetup", "-f", "--show", `/disks/${name}`]);
        dev = a.stdout.trim();
        if (a.code !== 0 || !LOOP.test(dev)) throw new Error("attaching the agent's disk failed");
        opts.onEvent?.({ kind: "disk.attach", agentId: s.agentId });
      }
      // Growth: the file first, then the loop device's size, then the filesystem (never shrinks here). Mounted (a running
      // container has the volume): resize2fs grows it online. Not mounted: resize2fs wants `e2fsck -f` first. Mounted-ness is
      // asked of the engine, never of e2fsck, which can't see the engine's mounts from inside the helper and must never run on a
      // mounted filesystem.
      if (!fresh && statSync(path).size < bytes) {
        // Truncated from inside the engine (unprivileged, as the file's owner): the engine's view of a host file can lag a
        // change made on the host (virtiofs caches its size), and losetup -c reads the engine's view.
        const t = await oneShot(plain(img, s.user, [`type=bind,src=${s.dir},dst=/disks`], ["truncate", "-s", String(bytes), `/disks/${name}`]), 120_000);
        if (t.code !== 0) throw new Error("growing the agent's disk failed: the file could not be resized");
        const c = await helper(img, s.dir, ["losetup", "-c", dev]);
        const using = await exec(["ps", "--quiet", "--filter", `volume=${volume(s.agentId, s.kind)}`, "--filter", "status=running"]);
        if (using.code !== 0) throw new Error("growing the agent's disk failed: the engine could not say whether it is in use");
        const mounted = using.stdout.trim() !== "";
        const f = c.code === 0 && !mounted ? await helper(img, s.dir, ["e2fsck", "-f", "-p", dev]) : c;
        if (f.code > 1) throw new Error("the agent's disk needs a manual check (e2fsck found problems it could not fix)");
        const g = c.code === 0 ? await helper(img, s.dir, ["resize2fs", dev]) : c;
        if (g.code !== 0) throw new Error(`growing the agent's disk failed: ${g.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
        opts.onEvent?.({ kind: "disk.resize", agentId: s.agentId });
      }
      // The volume points at the device; after an engine restart the device can change, and the volume is made again.
      const vol = volume(s.agentId, s.kind);
      const vi = await exec(["volume", "inspect", "--format", `{{index .Options "device"}} {{index .Labels "${opts.label.split("=")[0]}"}}`, vol]);
      if (vi.code === 0) {
        const [device, owner] = vi.stdout.trim().split(" ");
        if (owner !== opts.label.split("=")[1]) throw new Error("container runtime refused: a volume with this name is not ours (D34)");
        if (device !== dev) await must(["volume", "rm", vol], "replacing the disk's volume");
      }
      if (vi.code !== 0 || vi.stdout.trim().split(" ")[0] !== dev) {
        await must(["volume", "create", "--driver", "local", "--label", opts.label, "--opt", "type=ext4", "--opt", "o=nosuid,nodev", "--opt", `device=${dev}`, vol], "creating the disk's volume");
      }
      // Once per disk (until one copy is checked): the old folder's files, read-only, copied without following links, then
      // checked by manifest.
      if (existsSync(pending) && s.migrateFrom && existsSync(s.migrateFrom)) {
        dirOk(s.migrateFrom);
        const mounts = [`type=bind,src=${s.migrateFrom},dst=/from,readonly`, `type=volume,src=${vol},dst=/to`];
        await mustShot(plain(img, s.user, mounts, ["cp", "-a", "--no-dereference", "/from/.", "/to/"]), "copying the agent's files onto its disk");
        const manifest = async (d: string) => (await mustShot(plain(img, s.user, mounts, // files by size, everything else by type only (folder sizes differ between filesystems)
          ["find", d, "-mindepth", "1", "-path", `${d}/lost+found`, "-prune", "-o", "-type", "f", "-printf", "f %s %P\\n", "-o", "-printf", "%y %P\\n"]), "checking the copy")).stdout.split("\n").filter(Boolean).sort().join("\n");
        if (await manifest("/from") !== await manifest("/to")) throw new Error("the copy onto the agent's disk did not match; the old folder is untouched");
        rmSync(pending, { force: true });
        opts.onEvent?.({ kind: "disk.migrate", agentId: s.agentId });
      }
      return vol;
    },
    async shrink(s) {
      id(s.agentId); dirOk(s.dir);
      if (!USER.test(s.user) || s.user.split(":").some((n) => Number(n) === 0)) throw new Error("invalid user");
      if (!Number.isInteger(s.gb) || s.gb < 1 || s.gb > DISK_MAX_GB) throw new Error("invalid disk size");
      const name = fileName(s.agentId, s.kind), path = join(s.dir, name), bytes = s.gb * 1024 ** 3;
      if (!existsSync(path)) throw new Error("the agent has no disk yet");
      if (statSync(path).size <= bytes) return;
      const img = await imageId(s.image);
      // Offline only: resize2fs must never shrink a mounted filesystem, and e2fsck must never run on one.
      const using = await exec(["ps", "--quiet", "--filter", `volume=${volume(s.agentId, s.kind)}`, "--filter", "status=running"]);
      if (using.code !== 0 || using.stdout.trim() !== "") throw new Error("the agent's disk is in use; stop its container first");
      let dev = await loopOf(img, s.dir, name);
      if (!dev) {
        const fsck = await helper(img, s.dir, ["e2fsck", "-p", `/disks/${name}`]);
        if (fsck.code > 1) throw new Error("the agent's disk needs a manual check (e2fsck found problems it could not fix)");
        const a = await helper(img, s.dir, ["losetup", "-f", "--show", `/disks/${name}`]);
        dev = a.stdout.trim();
        if (a.code !== 0 || !LOOP.test(dev)) throw new Error("attaching the agent's disk failed");
      }
      const f = await helper(img, s.dir, ["e2fsck", "-f", "-p", dev]);
      if (f.code > 1) throw new Error("the agent's disk needs a manual check (e2fsck found problems it could not fix)");
      const r = await helper(img, s.dir, ["resize2fs", dev, `${s.gb}G`]);
      if (r.code !== 0) {
        const why = r.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300);
        if (/smaller than minimum|No space left/i.test(r.stderr)) throw new DiskTooSmall(`the files on the disk don't fit in ${s.gb} GB`);
        throw new Error(`shrinking the agent's disk failed: ${why}`);
      }
      // The filesystem now ends within `bytes`: detach, then shorten the file (in the engine, as its owner; see growth above).
      const d = await helper(img, s.dir, ["losetup", "-d", dev]);
      if (d.code !== 0) throw new Error("detaching the agent's disk failed");
      const t = await oneShot(plain(img, s.user, [`type=bind,src=${s.dir},dst=/disks`], ["truncate", "-s", String(bytes), `/disks/${name}`]), 120_000);
      if (t.code !== 0) throw new Error("shrinking the agent's disk failed: the file could not be resized");
      opts.onEvent?.({ kind: "disk.resize", agentId: s.agentId });
    },
    async release(agentId, kind, dir, image) {
      id(agentId);
      const vol = volume(agentId, kind);
      const vi = await exec(["volume", "inspect", "--format", `{{index .Labels "${opts.label.split("=")[0]}"}}`, vol]);
      if (vi.code === 0 && vi.stdout.trim() === opts.label.split("=")[1]) await exec(["volume", "rm", vol]);
      if (!existsSync(file(agentId, kind, dir))) return;
      const img = await imageId(image);
      const dev = await loopOf(img, dir, fileName(agentId, kind));
      if (dev) await helper(img, dir, ["losetup", "-d", dev]);
    },
    async archive(agentId, kind, outDir, outName, user, image) {
      id(agentId);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.tar\.gz$/.test(outName)) throw new Error("invalid archive name");
      dirOk(outDir);
      const img = await imageId(image);
      await mustShot(plain(img, user, [`type=volume,src=${volume(agentId, kind)},dst=/from,readonly`, `type=bind,src=${outDir},dst=/out`],
        ["tar", "-czf", `/out/${outName}`, "--exclude=./lost+found", "-C", "/from", "."]), "packing the agent's disk");
    },
  };
}
