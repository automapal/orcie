// D98: the Orcie-to-Orcie pairing by name, as one state machine that both ends run. It holds no I/O: the cloud mailbox, the name statement
// check, the keys and the pin store come in as ports, so every rule here is tested with two instances wired through a fake cloud.
//
//   A (sender)                                   B (receiver)
//   invite {commit}                  ------>
//                                    <------     respond {key, nonce}
//   reveal {key, nonce}              ------>     (B checks the reveal against the commit; both now show the same code)
//                                    <------     confirm {sig}        (B's owner pressed Accept)
//   ack {sig}                        ------>     (B pins A)
//                                    <------     ready {}
//   (A pins B)
//
// Rules: names in the transcript come from the cloud-signed name statement, never from a frame; keys must be 32 bytes and nonces 16;
// the revealed key must be the statement's key; each frame is taken only in the state that expects it; a pin is never replaced;
// anything that does not fit ends the invite as `failed` with nothing pinned. The code never leaves the instance.
import { checkReveal, pairCode, pairCommit, pairTranscriptHash, type PairTranscript } from "./pairing-code.js";

export const INVITE_TTL_MS = 7 * 24 * 3600_000;
export const KEY_LEN = 32;
export const NONCE_LEN = 16;
export const MAX_PENDING_IN = 5;

export type FrameKind = "invite" | "respond" | "reveal" | "confirm" | "ack" | "ready";
export type OutState = "waiting" | "code" | "paired" | "not_accepted" | "failed" | "cancelled";
export type InState = "code" | "confirming" | "paired" | "failed" | "declined";
export type InviteErrorCode = "name_unknown" | "self_invite" | "already_open" | "invite_blocked" | "invite_ended" | "rate_limited" | "cloud_unreachable" | "no_name";

export class PairingError extends Error {
  constructor(public code: InviteErrorCode) { super(code); }
}

export interface InviteView {
  id: string;
  direction: "out" | "in";
  name: string;
  state: OutState | InState;
  /** Six digits, only while the state is `code`. */
  code?: string;
  expiresAt: string;
}

export interface NameKey { name: string; publicKey: Uint8Array; instanceId: string }

export interface PairingPorts {
  now(): number;
  random(n: number): Uint8Array;
  newId(): string;
  /** This Orcie's active cloud name, or undefined when it is not linked or has no name. */
  myName(): string | undefined;
  myKey(): Uint8Array;
  sign(msg: Uint8Array): Uint8Array;
  verify(key: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean;
  /** The checked name statement (`verifyNameStatement`), or undefined when the name is unknown or the statement does not verify. */
  statement(name: string): Promise<NameKey | undefined>;
  send(to: string, kind: FrameKind, inviteId: string, payload: Record<string, string>): Promise<void>; // throws PairingError
  decline(inviteId: string): Promise<void>;
  cancel(inviteId: string): Promise<void>;
  /** Pins a peer key. False when that name is already pinned to a different key: a pin is never replaced. */
  pin(peer: NameKey): boolean;
  audit(event: string, detail: Record<string, string>): void;
  changed(): void;
}

interface Rec {
  id: string;
  dir: "out" | "in";
  peer: NameKey;
  state: OutState | InState | "responded" | "acked";
  expiresAt: number;
  commit?: string; // B: A's commitment
  myNonce: Uint8Array;
  peerNonce?: Uint8Array;
  code?: string;
  hash?: Uint8Array;
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64url");
const unb64 = (s: unknown, len: number): Uint8Array | undefined => {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+$/.test(s)) return undefined;
  const b = Buffer.from(s, "base64url");
  return b.length === len ? b : undefined;
};
const sigMsg = (role: "receiver" | "sender", hash: Uint8Array) => Buffer.concat([Buffer.from(`orcie-pair-sig-v1:${role}:`), Buffer.from(hash)]);

export function createPairing(p: PairingPorts) {
  const recs = new Map<string, Rec>();
  const touch = () => p.changed();

  const transcript = (r: Rec): PairTranscript => {
    const mine = { name: p.myName() ?? "", key: p.myKey() };
    return r.dir === "out"
      ? { nameA: mine.name, nameB: r.peer.name, keyA: mine.key, keyB: r.peer.publicKey, nonceA: r.myNonce, nonceB: r.peerNonce! }
      : { nameA: r.peer.name, nameB: mine.name, keyA: r.peer.publicKey, keyB: mine.key, nonceA: r.peerNonce!, nonceB: r.myNonce };
  };
  const fail = (r: Rec, why: string) => {
    if (r.state === "failed" || r.state === "paired") return;
    r.state = "failed";
    p.audit("pairing.failed", { id: r.id, why });
    touch();
  };
  const sweep = () => {
    const t = p.now();
    for (const r of recs.values()) {
      if (t < r.expiresAt || r.state === "paired" || r.state === "failed" || r.state === "cancelled" || r.state === "declined" || r.state === "not_accepted") continue;
      if (r.dir === "out" && (r.state === "waiting")) r.state = "not_accepted";
      else r.state = r.dir === "out" ? "not_accepted" : "failed";
      touch();
    }
  };

  const view = (r: Rec): InviteView | undefined => {
    // A receiver row is not shown until the code exists: B's owner sees an invite only when there is something to compare.
    if (r.dir === "in" && (r.state === "responded")) return undefined;
    let state = r.state as OutState | InState;
    if (r.state === "acked") state = "code";
    if (r.dir === "out" && state === "code" && !r.code) state = "waiting";
    const v: InviteView = { id: r.id, direction: r.dir, name: r.peer.name, state, expiresAt: new Date(r.expiresAt).toISOString() };
    if (state === "code" && r.code) v.code = r.code;
    return v;
  };

  const pendingIn = () => [...recs.values()].filter((r) => r.dir === "in" && (r.state === "responded" || r.state === "code" || r.state === "confirming")).length;

  return {
    list(): InviteView[] {
      sweep();
      return [...recs.values()].map(view).filter((v): v is InviteView => !!v);
    },

    /** A: send the invite. */
    async start(name: string): Promise<InviteView> {
      const me = p.myName();
      if (!me) throw new PairingError("no_name");
      if (name === me) throw new PairingError("self_invite");
      const st = await p.statement(name);
      if (!st || st.name !== name) throw new PairingError("name_unknown");
      const id = p.newId();
      const nonceA = p.random(NONCE_LEN);
      await p.send(name, "invite", id, { commit: pairCommit(p.myKey(), nonceA) });
      const r: Rec = { id, dir: "out", peer: st, state: "waiting", expiresAt: p.now() + INVITE_TTL_MS, myNonce: nonceA };
      recs.set(id, r);
      p.audit("peer.invite_sent", { id, peer: name });
      touch();
      return view(r)!;
    },

    /** B: the owner pressed Accept. Only in `code`; a second press while `confirming` changes nothing. */
    async accept(id: string): Promise<InviteView | undefined> {
      sweep();
      const r = recs.get(id);
      if (!r || r.dir !== "in") return undefined;
      if (r.state === "confirming") return view(r);
      if (r.state !== "code") throw new PairingError("invite_ended");
      const sig = p.sign(sigMsg("receiver", r.hash!));
      r.state = "confirming";
      touch();
      try { await p.send(r.peer.name, "confirm", r.id, { sig: b64(sig) }); } catch (e) { fail(r, "confirm_send"); throw e; }
      return view(r);
    },

    /** B: the owner declined. Reported to the cloud only. */
    async decline(id: string): Promise<boolean> {
      sweep();
      const r = recs.get(id);
      if (!r || r.dir !== "in") return false;
      if (r.state !== "code" && r.state !== "confirming") throw new PairingError("invite_ended");
      r.state = "declined";
      touch();
      await p.decline(id).catch(() => {});
      return true;
    },

    /** A: the owner cancelled. */
    async cancel(id: string): Promise<boolean> {
      sweep();
      const r = recs.get(id);
      if (!r || r.dir !== "out") return false;
      if (r.state === "paired" || r.state === "failed" || r.state === "cancelled" || r.state === "not_accepted") throw new PairingError("invite_ended");
      r.state = "cancelled";
      touch();
      await p.cancel(id).catch(() => {});
      return true;
    },

    /** The cloud says these invites were cancelled by the sender (the mailbox `ended` list). */
    ended(ids: string[]) {
      for (const id of ids) {
        const r = recs.get(id);
        if (!r || r.dir !== "in" || r.state === "paired" || r.state === "failed") continue;
        r.state = "failed";
        p.audit("pairing.cancelled_by_sender", { id });
        touch();
      }
    },

    /** One frame from the cloud mailbox. `from` is the sender's name as the cloud authenticated it. */
    async onFrame(f: { inviteId: string; kind: FrameKind; from: string; payload: Record<string, unknown> }): Promise<void> {
      sweep();
      const r = recs.get(f.inviteId);
      if (f.kind === "invite") {
        if (r || pendingIn() >= MAX_PENDING_IN) return;
        const commit = typeof f.payload.commit === "string" && /^[A-Za-z0-9_-]{43}$/.test(f.payload.commit) ? f.payload.commit : undefined;
        const st = await p.statement(f.from);
        if (!commit || !st || st.name !== f.from || !p.myName() || f.from === p.myName()) return;
        const nonceB = p.random(NONCE_LEN);
        const rec: Rec = { id: f.inviteId, dir: "in", peer: st, state: "responded", expiresAt: p.now() + INVITE_TTL_MS, commit, myNonce: nonceB };
        recs.set(rec.id, rec);
        try { await p.send(f.from, "respond", rec.id, { key: b64(p.myKey()), nonce: b64(nonceB) }); } catch (e) { recs.delete(rec.id); if (e instanceof PairingError && (e.code === "cloud_unreachable" || e.code === "rate_limited")) throw e; } // busy or down: rethrown, so the caller keeps the frame and tries again; any other answer means the cloud has this invite or has ended it, so the frame is done
        return;
      }
      if (!r || r.peer.name !== f.from) return; // unknown invite, or a frame from someone who is not the other party
      const kindOk: Record<string, [Rec["dir"], Rec["state"]]> = {
        respond: ["out", "waiting"], reveal: ["in", "responded"], confirm: ["out", "code"], ack: ["in", "confirming"], ready: ["out", "acked"],
      };
      const want = kindOk[f.kind];
      if (!want || r.dir !== want[0] || r.state !== want[1]) return; // out of order: dropped, never acted on

      if (f.kind === "respond") {
        const key = unb64(f.payload.key, KEY_LEN), nonce = unb64(f.payload.nonce, NONCE_LEN);
        if (!key || !nonce || Buffer.compare(Buffer.from(key), Buffer.from(r.peer.publicKey)) !== 0) return fail(r, "respond_key");
        r.peerNonce = nonce;
        r.code = pairCode(transcript(r));
        r.hash = pairTranscriptHash(transcript(r));
        r.state = "code";
        touch();
        try { await p.send(r.peer.name, "reveal", r.id, { key: b64(p.myKey()), nonce: b64(r.myNonce) }); } catch { fail(r, "reveal_send"); }
        return;
      }
      if (f.kind === "reveal") {
        const key = unb64(f.payload.key, KEY_LEN), nonce = unb64(f.payload.nonce, NONCE_LEN);
        if (!key || !nonce) return fail(r, "reveal_shape");
        if (!checkReveal(r.commit!, key, nonce)) { p.audit("pairing.commit_mismatch", { id: r.id }); return fail(r, "commit_mismatch"); }
        if (Buffer.compare(Buffer.from(key), Buffer.from(r.peer.publicKey)) !== 0) return fail(r, "reveal_key");
        r.peerNonce = nonce;
        r.code = pairCode(transcript(r));
        r.hash = pairTranscriptHash(transcript(r));
        r.state = "code";
        touch();
        return;
      }
      if (f.kind === "confirm") {
        const sig = unb64(f.payload.sig, 64);
        if (!sig || !p.verify(r.peer.publicKey, sigMsg("receiver", r.hash!), sig)) return fail(r, "confirm_sig");
        r.state = "acked";
        try { await p.send(r.peer.name, "ack", r.id, { sig: b64(p.sign(sigMsg("sender", r.hash!))) }); } catch { fail(r, "ack_send"); }
        return;
      }
      if (f.kind === "ack") {
        const sig = unb64(f.payload.sig, 64);
        if (!sig || !p.verify(r.peer.publicKey, sigMsg("sender", r.hash!), sig)) return fail(r, "ack_sig");
        if (!p.pin(r.peer)) return fail(r, "pin_conflict");
        r.state = "paired";
        p.audit("peer.invite_accepted", { id: r.id, peer: r.peer.name });
        touch();
        try { await p.send(r.peer.name, "ready", r.id, {}); } catch { /* A pins only on ready; B stays paired and A can retry the invite */ }
        return;
      }
      if (f.kind === "ready") {
        if (!p.pin(r.peer)) return fail(r, "pin_conflict");
        r.state = "paired";
        p.audit("peer.invite_accepted", { id: r.id, peer: r.peer.name });
        touch();
      }
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;
