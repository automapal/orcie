// D63: fetch_file and share_file (spec 03.5, contract files.ts). The bytes cross host to container only, through the turn's
// FileIO (the container has no route to the server): fetch pushes a file into the agent's /data/files, share pulls one from its
// storage. Everything that decides is here, on the server; the agent service only checks the folder it writes and reads.
import { randomBytes } from "node:crypto";
import { guarded } from "./taint-guard.js";
import { FILE_ID_PATTERN, FILE_LIMITS } from "@orcie/contract";
import type { AuditLog, Clock, FileIO, StoredFile, ToolContext } from "../ports.js";
import type { FileDisk } from "../adapters/file-disk.js";
import { cleanFileName, detectType } from "./files.js";

/** Bytes fetch_file serves one agent in any 24 hours. A rolling window, not a running total: a total would lock an agent out
 *  for good after 2 GB, and a UTC-day count lets it take 4 GB across midnight. */
export const FETCH_BYTES_PER_24H = 2 * 1024 * 1024 * 1024;
export const SHARES_PER_MINUTE = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface FileToolDeps {
  clock: Clock;
  audit: AuditLog;
  disk: Pick<FileDisk, "open" | "receive" | "commit" | "discard" | "remove">;
  store: {
    file(id: string): StoredFile | undefined;
    fileOrigin?(id: string): { senderRole: string; tainted: boolean } | undefined;
    addFile(f: Omit<StoredFile, "messageSeq">): void;
    deleteFile?(id: string): void;
    agentFileBytes?(): number;
  };
  /** Is the agent a member of the conversation now (asked on every call). */
  isMember(agentId: string, conversationId: string): boolean;
  /** #505: may the agent read the conversation without being a member (an active mirror it was added to). fetch_file only; never posting. */
  canRead?(agentId: string, conversationId: string): boolean;
  /** The instance-wide budget of stored bytes (domain/files.ts uploadBudget). */
  uploads: { start(): { take(n: number): boolean; release(): void } };
  /** True when the text holds a vault secret or a live agent token: such a file is never shared. */
  holdsSecret(agentId: string, text: string): boolean;
  /** Posts the agent's message with the file attached; false if it can't post there now. */
  post(agentId: string, conversationId: string, text: string, tainted: boolean, fileId: string): boolean;
}

export interface FileTools { call(ctx: ToolContext, name: string, args: unknown, io: FileIO | undefined): Promise<string> }

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);

async function readAll(stream: NodeJS.ReadableStream, max: number): Promise<Buffer | undefined> {
  const parts: Buffer[] = []; let n = 0;
  for await (const c of stream as AsyncIterable<Buffer>) { n += c.length; if (n > max) return undefined; parts.push(c); }
  return Buffer.concat(parts);
}

export function createFileTools(d: FileToolDeps): FileTools {
  const served = new Map<string, Array<{ at: number; bytes: number }>>(); // agent -> fetches in the last 24 h
  const sharedToday = new Map<string, { day: string; bytes: number }>();
  const shares = new Map<string, number[]>();
  const arg = (args: unknown, key: string, max: number, required = true): string | undefined => {
    const v = args && typeof args === "object" ? (args as Record<string, unknown>)[key] : undefined;
    if (v === undefined && !required) return undefined;
    if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Error(`${key} is missing or too long`);
    return v;
  };

  async function fetchFile(ctx: ToolContext, args: unknown, io: FileIO): Promise<string> {
    const id = arg(args, "id", 40)!;
    const f = FILE_ID_PATTERN.test(id) ? d.store.file(id) : undefined;
    // Membership now, on every call: after a removal or a lay-off it is the same answer as a file that doesn't exist.
    if (!f || f.state !== undefined || !(d.isMember(ctx.agentId, f.conversationId) || d.canRead?.(ctx.agentId, f.conversationId) === true)) throw new Error("no such file");
    const now = d.clock.now().getTime();
    const recent = (served.get(ctx.agentId) ?? []).filter((x) => now - x.at < DAY_MS);
    const used = recent.reduce((a, x) => a + x.bytes, 0);
    if (used + f.size > FETCH_BYTES_PER_24H) {
      served.set(ctx.agentId, recent);
      d.audit.record({ kind: "file.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: "fetchBytesPer24h" }, d.clock.now());
      throw new Error("you fetched 2 GB of files in the last 24 hours; try again later");
    }
    const opened = d.disk.open(f.id);
    if (!opened) throw new Error("no such file");
    const bytes = await readAll(opened.stream, FILE_LIMITS.maxBytes);
    if (!bytes) throw new Error("no such file");
    // Any file the owner didn't upload may have been written from untrusted input: the rest of the turn is tainted. An
    // unattached file can only be the owner's own upload.
    const origin = d.store.fileOrigin?.(f.id);
    if (origin && (origin.senderRole !== "owner" || origin.tainted)) { ctx.taint?.(); ctx.tainted = true; }
    const path = await io.push(f.id, f.name, bytes);
    recent.push({ at: now, bytes: Math.max(f.size, bytes.length) }); served.set(ctx.agentId, recent);
    d.audit.record({ kind: "file.fetched", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${f.id} ${bytes.length}` }, d.clock.now());
    return `Saved ${f.name} (${sizeText(bytes.length)}) to ${path}`;
  }

  async function shareFile(ctx: ToolContext, args: unknown, io: FileIO): Promise<string> {
    // Defence in depth: the gate refuses it in a tainted turn already (GATED).
    if (guarded(ctx)) throw new Error("not available while handling untrusted input"); // D102: not in relaxed mode
    const path = arg(args, "path", 1000)!;
    const caption = arg(args, "caption", 2000, false);
    const now = d.clock.now();
    const w = (shares.get(ctx.agentId) ?? []).filter((t) => now.getTime() - t < 60_000);
    if (w.length >= SHARES_PER_MINUTE) { shares.set(ctx.agentId, w); throw new Error("at most 10 files a minute; try again shortly"); }
    w.push(now.getTime()); shares.set(ctx.agentId, w);
    if (!d.isMember(ctx.agentId, ctx.conversationId)) throw new Error("you can't post in this conversation now");
    const refuse = (limit: string, msg: string): never => {
      d.audit.record({ kind: "file.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: limit }, now);
      throw new Error(msg);
    };
    const day = now.toISOString().slice(0, 10);
    const today = sharedToday.get(ctx.agentId)?.day === day ? sharedToday.get(ctx.agentId)!.bytes : 0;
    const agentTotal = d.store.agentFileBytes?.() ?? 0;
    const pulled = await io.pull(path, FILE_LIMITS.maxBytes);
    const claim = d.uploads.start();
    const take = (n: number) => today + n <= FILE_LIMITS.agentBytesPerDay && agentTotal + n <= FILE_LIMITS.agentTotalBytes && claim.take(n);
    let got: Awaited<ReturnType<FileDisk["receive"]>>;
    let size = 0;
    try { got = await d.disk.receive(pulled.body, { maxBytes: FILE_LIMITS.maxBytes, take: (n) => { size += n; return take(n); } }); } catch (e) { claim.release(); throw e; }
    if (!got.ok) {
      claim.release();
      pulled.body.destroy();
      if (got.code === "too_large") return refuse("maxBytes", "the file is over 25 MB");
      if (got.code === "aborted") throw new Error("the file could not be read");
      if (today + size > FILE_LIMITS.agentBytesPerDay) return refuse("agentBytesPerDay", "you shared 200 MB of files today; try again tomorrow");
      if (agentTotal + size > FILE_LIMITS.agentTotalBytes) return refuse("agentTotalBytes", "the space for files agents share is full");
      return refuse("instanceBytes", "the file store is full");
    }
    const fid = `f_${randomBytes(16).toString("base64url")}`;
    try {
      d.disk.commit(got.tmp, fid);
    } catch { claim.release(); d.disk.discard(got.tmp); throw new Error("the file could not be stored"); }
    const drop = () => { d.disk.remove(fid); d.store.deleteFile?.(fid); };
    // A vault password or a live agent token in the bytes or the caption: never shared.
    const opened = d.disk.open(fid);
    const bytes = opened ? await readAll(opened.stream, FILE_LIMITS.maxBytes) : undefined;
    if (!bytes || d.holdsSecret(ctx.agentId, bytes.toString("utf8")) || d.holdsSecret(ctx.agentId, bytes.toString("latin1")) || (caption !== undefined && d.holdsSecret(ctx.agentId, caption))) {
      claim.release(); d.disk.remove(fid);
      return refuse("secret", "the file or its caption holds a password or a token; it was not shared");
    }
    const name = cleanFileName(encodeURIComponent(pulled.name));
    try { d.store.addFile({ id: fid, conversationId: ctx.conversationId, name, contentType: detectType(got.head), size: got.size, createdAt: now.toISOString() }); }
    finally { claim.release(); }
    if (!d.post(ctx.agentId, ctx.conversationId, caption ?? name, ctx.tainted, fid)) { drop(); throw new Error("you can't post in this conversation now"); }
    sharedToday.set(ctx.agentId, { day, bytes: today + got.size });
    d.audit.record({ kind: "file.shared", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${fid} ${got.size}` }, now);
    return `Shared ${name} (${sizeText(got.size)}) as ${fid}`;
  }

  return {
    async call(ctx, name, args, io) {
      if (!io) throw new Error("files are not available for this agent");
      if (name === "fetch_file") return fetchFile(ctx, args, io);
      if (name === "share_file") return shareFile(ctx, args, io);
      throw new Error("unknown tool");
    },
  };
}

/**
 * What share_file must never send (QA on D63): a vault secret, granted or not; a live external-agent token; the agent's own
 * container token. The agent service refuses its per-turn tokens and model keys on its side, where they live.
 */
export function platformSecretCheck(d: {
  vaultSecrets: (agentId: string) => ReadonlyArray<{ secret: string }>;
  containsLiveToken: (text: string) => boolean;
  agentToken: (agentId: string) => string | undefined;
}): (agentId: string, text: string) => boolean {
  return (agentId, text) => {
    const own = d.agentToken(agentId);
    if (own && own.length >= 16 && text.includes(own)) return true;
    if (d.vaultSecrets(agentId).some((v) => v.secret.length >= 4 && text.includes(v.secret))) return true;
    return d.containsLiveToken(text);
  };
}
