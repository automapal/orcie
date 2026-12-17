// D98: the instance's signed client for the cloud's invite mailbox. It builds no address or key of its own: `base` and `fetch` come
// from the instance's cloud options (or the test-only local cloud), the signer is the instance key. Every request carries the four
// headers from the shared `inviteRequestHeaders`, signed over `inviteRequestMessage`, so the cloud's verifier and this client cannot drift.
import { inviteRequestHeaders, inviteRequestMessage } from "@orcie/contract";
import { PairingError, type FrameKind } from "../domain/pairing.js";

export interface MailboxFrame { id: number; inviteId: string; kind: FrameKind; from: string; payload: Record<string, unknown> }
export interface Mailbox { frames: MailboxFrame[]; ended: string[] }

export interface InviteClientOptions {
  base: string;
  fetch: typeof fetch;
  /** The instance id the cloud knows this instance by; undefined while it is not linked. */
  instanceId(): string | undefined;
  sign(msg: Uint8Array): Uint8Array;
  nowS(): number;
  nonce(): string;
  /** The abort signal for each request; defaults to 15 s, so a hung connection ends the poll tick instead of holding it for ever. */
  signal?(): AbortSignal;
  /** D135: the release and OS, sent with every call so the owner's install counts can show the mix. Not signed; the cloud checks their shape. */
  client?: { version: string; os: string };
}

const CODES = new Set(["name_unknown", "self_invite", "already_open", "invite_blocked", "invite_ended"]);

/**
 * Maps the cloud's refusal to the owner-facing codes; anything else, including a dead connection, is `cloud_unreachable`.
 * `daily_cap` ("too many invites today") is the cloud's daily cap and the only 429 the owner sees as `rate_limited`. Every other 429
 * (`rate_limited`, the per-instance or per-address limit; `mailbox_full`) is the cloud being busy: `cloud_unreachable`. The code
 * decides, never the `retry-after` header.
 */
export function refusal(_status: number, body: unknown): PairingError {
  const e = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  if (e === "daily_cap") return new PairingError("rate_limited");
  if (typeof e === "string" && CODES.has(e)) return new PairingError(e as never);
  if (e === "gone" || e === "not_found" || e === "out_of_order" || e === "invite_exists") return new PairingError("invite_ended"); // the cloud already has or has ended this invite
  return new PairingError("cloud_unreachable");
}

export function createInviteClient(o: InviteClientOptions) {
  async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const id = o.instanceId();
    if (!id) throw new PairingError("no_name");
    const raw = body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body));
    const parts = { method, path, iat: o.nowS(), nonce: o.nonce(), body: raw };
    const sig = Buffer.from(o.sign(inviteRequestMessage(parts))).toString("base64url");
    let res: Response;
    try {
      res = await o.fetch(o.base.replace(/\/+$/, "") + path, {
        method,
        signal: (o.signal ?? (() => AbortSignal.timeout(15_000)))(),
        headers: { ...inviteRequestHeaders(id, parts, sig), ...(o.client ? { "orcie-version": o.client.version, "orcie-os": o.client.os } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: Buffer.from(raw) }),
      });
    } catch { throw new PairingError("cloud_unreachable"); }
    let json: unknown = undefined;
    try { json = await res.json(); } catch { /* an empty or non-JSON answer */ }
    return { status: res.status, json };
  }
  const ok = (r: { status: number; json: unknown }) => { if (r.status < 200 || r.status >= 300) throw refusal(r.status, r.json); };

  return {
    async send(to: string, kind: FrameKind, inviteId: string, payload: Record<string, string>): Promise<void> {
      ok(await call("POST", "/api/v1/invites", { to, kind, inviteId, payload }));
    },
    async decline(inviteId: string): Promise<void> { ok(await call("POST", `/api/v1/invites/${inviteId}/decline`)); },
    async cancel(inviteId: string): Promise<void> { ok(await call("DELETE", `/api/v1/invites/${inviteId}`)); },
    async poll(): Promise<Mailbox> {
      const r = await call("GET", "/api/v1/mailbox");
      ok(r);
      const b = r.json as { frames?: unknown; ended?: unknown } | undefined;
      const frames = Array.isArray(b?.frames) ? (b!.frames as unknown[]).filter((f): f is MailboxFrame => !!f && typeof f === "object" && typeof (f as MailboxFrame).id === "number" && typeof (f as MailboxFrame).inviteId === "string" && typeof (f as MailboxFrame).from === "string" && typeof (f as MailboxFrame).kind === "string" && !!(f as MailboxFrame).payload && typeof (f as MailboxFrame).payload === "object") : [];
      const ended = Array.isArray(b?.ended) ? (b!.ended as unknown[]).filter((e): e is string => typeof e === "string") : [];
      return { frames, ended };
    },
    /** Tells the cloud these frames were taken, so it drops them. Called only after the frames were handled. */
    async received(ids: number[]): Promise<void> { if (ids.length) ok(await call("POST", "/api/v1/mailbox/received", { ids })); },
  };
}
export type InviteClient = ReturnType<typeof createInviteClient>;
