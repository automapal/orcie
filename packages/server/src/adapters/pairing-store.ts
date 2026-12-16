// D98: the PairingStore the owner routes call. It joins the state machine (domain/pairing.ts), the signed mailbox client and the sqlite
// record. The machine is the only place invite state moves; the record keeps a copy of each row (never a code, nonce or key) so finished
// rows and pins survive a restart. Nothing in progress resumes: at start every unfinished row ends (incoming `failed`, with no decline
// sent; outgoing `failed`, or `not_accepted` once past its expiry, and the cloud is told with the sender's DELETE so the slot frees).
import { createHash } from "node:crypto";
import { InviteError, type InviteRow, type InviteView, type PairingRecord, type PairingStore } from "../ports.js";
import { createPairing, PairingError, type NameKey, type PairingPorts } from "../domain/pairing.js";
import type { InviteClient } from "./invite-client.js";

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const UNFINISHED_OUT = new Set(["waiting", "code"]);
const UNFINISHED_IN = new Set(["code", "confirming"]);

export interface PairingStoreOptions {
  record: PairingRecord;
  client: InviteClient;
  myName(): string | undefined;
  myKey(): Uint8Array;
  sign(msg: Uint8Array): Uint8Array;
  verify(key: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean;
  statement(name: string): Promise<NameKey | undefined>;
  now(): number;
  random(n: number): Uint8Array;
  newId(): string;
  audit(event: string, detail: Record<string, string>): void;
  /** Called after a pin was taken (a new one, or the same key again), so the paired instance can become a peer. */
  onPinned?(peer: { name: string; publicKey: Uint8Array }): void;
  /** Asked before the pin: true when another peer already holds this name with a different key (the pairing then fails, nothing is touched). */
  peerConflict?(peer: { name: string; publicKey: Uint8Array }): boolean;
}

export const fingerprint = (key: Uint8Array): string => createHash("sha256").update(key).digest("hex");

const asInviteError = (e: unknown): never => { throw e instanceof PairingError ? new InviteError(e.code) : e; };

export function createPairingStore(o: PairingStoreOptions): PairingStore & { tick(): Promise<void>; sweepOnStart(): Promise<void>; run(ms: number): void; stop(): void } {
  const listeners = new Set<() => void>();
  const first = new Map<string, string>(); // when each row was first seen, for the record's createdAt
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticking = false;
  let failed = false; // the last tick ended in a failed poll (the cloud busy, down or not linked)
  let failures = 0, skip = 0; // the timer's back-off: after n failures in a row it skips 2^n - 1 ticks, at most 11 (about a minute)

  const sync = (): void => {
    for (const v of core.list()) {
      const at = new Date(o.now()).toISOString();
      if (!first.has(v.id)) first.set(v.id, at);
      // No code, nonce or key is ever written: the record holds the view fields only.
      o.record.put({ id: v.id, direction: v.direction, peerName: v.name, state: v.state, expiresAt: v.expiresAt, createdAt: first.get(v.id)!, updatedAt: at } as InviteRow);
    }
    for (const f of [...listeners]) f();
  };

  const ports: PairingPorts = {
    now: o.now, random: o.random, newId: o.newId, myName: o.myName, myKey: o.myKey, sign: o.sign, verify: o.verify, statement: o.statement,
    send: (to, kind, id, payload) => o.client.send(to, kind, id, payload),
    decline: (id) => o.client.decline(id),
    cancel: (id) => o.client.cancel(id),
    pin: (peer) => {
      if (o.peerConflict?.(peer)) return false;
      
      const ok = o.record.pin(peer.name, fingerprint(peer.publicKey), new Date(o.now()));
      if (ok) o.onPinned?.(peer);
      return ok;
    },
    audit: o.audit,
    changed: sync,
  };
  const core = createPairing(ports);

  const fromRows = (): InviteView[] => {
    const live = new Set(core.list().map((v) => v.id));
    return o.record.list().filter((r) => !live.has(r.id)).map((r) => ({ id: r.id, direction: r.direction, name: r.peerName, state: r.state, ...(r.expiresAt ? { expiresAt: r.expiresAt } : {}) }) as InviteView);
  };

  return {
    list: () => [...core.list() as InviteView[], ...fromRows()],
    start: (name) => core.start(name).then((v) => v as InviteView, asInviteError),
    // The first statement is the core call: its state change happens before any await, so two presses cannot both send `confirm`.
    accept: (id) => core.accept(id).then((v) => v as InviteView | undefined, asInviteError),
    decline: (id) => core.decline(id).catch(asInviteError),
    cancel: (id) => core.cancel(id).catch(asInviteError),
    onChange(f) { listeners.add(f); return () => { listeners.delete(f); }; },

    /** One poll: hand each frame to the machine in order, then tell the cloud which ones were taken. */
    async tick() {
      if (ticking) return;
      ticking = true; failed = false;
      try {
        const box = await o.client.poll();
        const done: number[] = [];
        // A frame the machine could not judge (the cloud was busy or down when it checked a name) is not acknowledged, so the cloud
        // hands it over again next tick; the rest of that invite's frames wait behind it, other invites go on.
        const held = new Set<string>();
        for (const f of box.frames) {
          if (held.has(f.inviteId)) continue;
          try { await core.onFrame(f); done.push(f.id); } catch { held.add(f.inviteId); }
        }
        core.ended(box.ended);
        await o.client.received(done);
      } catch { failed = true; /* cloud unreachable or not linked: try again later */ } finally { ticking = false; }
    },
    /** The timer backs off after a failed poll (a 429 from the cloud included) so a busy cloud is not hit every 5 s; one good poll resets it. */
    run(ms) {
      if (timer) return;
      timer = setInterval(() => {
        if (skip > 0) { skip--; return; }
        void this.tick().then(() => { if (failed) { failures++; skip = Math.min(2 ** failures - 1, 11); } else { failures = 0; skip = 0; } });
      }, ms);
      timer.unref?.();
    },
    stop() { if (timer) { clearInterval(timer); timer = undefined; } },

    async sweepOnStart() {
      const t = o.now();
      for (const r of o.record.list()) {
        const out = r.direction === "out";
        if (!(out ? UNFINISHED_OUT : UNFINISHED_IN).has(r.state)) continue;
        const to = out ? (r.expiresAt && Date.parse(r.expiresAt) <= t ? "not_accepted" : "failed") : "failed";
        o.record.setState(r.id, r.state, to as InviteRow["state"], new Date(t));
        if (out) await o.client.cancel(r.id).catch(() => {}); // frees the cloud's one-open-invite slot; never a decline for an incoming row
      }
    },
  };
}
