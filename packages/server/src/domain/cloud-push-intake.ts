// [automapal-orcie-fe-3] Q150c (#2038 §5): what the instance does with a chat push from the relay. No I/O of its own: the
// envelope check, the binding lookup, the open request and the plugin call all come in as deps.
//
// PUSH: no shared-mode binding and no live pair code means `no_binding` before the body is looked at. Otherwise the envelope is
// checked (a refusal is `bad_envelope`, audited with its reason), then the binding: found by `binding_ref`, in shared mode, on,
// with a hook, and its stored space the envelope's. Only then `{ok}`, and the event is held, not delivered.
// PUSH_DONE: the held event goes to the plugin as `hook.request`, with only `content-type` and `orcie-via: cloud` as headers and a
// request that `hook.verify {type:"cloud"}` accepts. RESET, a drop or no PUSH_DONE: the held event is dropped (`done_lost`).
import type { Checked } from "./cloud-signin.js";
import type { PushClaims } from "./cloud-push.js";

export type PushAnswer = { readonly ok: true } | { readonly code: string };
/** At most this many pushes wait for their PUSH_DONE at once; past it the oldest is dropped. */
export const HELD_PUSHES_MAX = 64;
export const CLOUD_HEADERS: Readonly<Record<string, string>> = Object.freeze({ "content-type": "application/json", "orcie-via": "cloud" });

export interface CloudBinding {
  readonly pluginId: string;
  readonly bindingId: string;
  readonly bindingRef: string;
  /** `cloud` for a shared-mode binding (Q159); an own-mode one never takes a push. */
  readonly reach: "cloud" | "own";
  readonly space: string | undefined;
  readonly state: string;
  /** Its channel entry's hook path, if it has one. */
  readonly hook: string | undefined;
}

export interface CloudPushDeps {
  /** Checks the envelope against the live cloud keys for this instance and spends its jti. */
  verify(token: string, body: Buffer): Checked<PushClaims>;
  hasSharedBinding(): boolean;
  hasLiveCode(): boolean;
  cloudBinding(ref: string): CloudBinding | undefined;
  openRequest(pluginId: string, path: string, bindingId: string | undefined, headers: Readonly<Record<string, string>>, body: Buffer, via: "cloud"): string | undefined;
  hookRequest(pluginId: string, params: { path: string; bindingRef?: string; requestId?: string; headers: Readonly<Record<string, string>>; body: string }): Promise<unknown>;
  /** Q159: a pairing message, delivered. Unset until pairing lands: a pair push is then refused. */
  pair?(claims: PushClaims, body: Buffer): void | Promise<void>;
  audit(kind: string, detail: string): void;
}

type Held = { readonly claims: PushClaims; readonly binding?: CloudBinding };

export function createCloudPushIntake(deps: CloudPushDeps) {
  const held = new Map<string, Held>();
  const audit = (detail: string) => { try { deps.audit("channel.cloud_push", detail); } catch { /* the audit never stops a push */ } };
  const hold = (envelope: string, h: Held): PushAnswer => {
    held.delete(envelope);
    while (held.size >= HELD_PUSHES_MAX) { const first = held.keys().next().value as string; held.delete(first); audit("done_lost evicted"); }
    held.set(envelope, h);
    return { ok: true };
  };

  const onPush = (envelope: string, body: Buffer): PushAnswer => {
    const pairing = !!deps.pair && deps.hasLiveCode();
    if (!deps.hasSharedBinding() && !pairing) return { code: "no_binding" };
    const v = deps.verify(envelope, body);
    if (!v.ok) { audit(`refused ${v.reason}`); return { code: "bad_envelope" }; }
    const c = v.value;
    if (c.kind === "pair") return pairing ? hold(envelope, { claims: c }) : { code: "no_binding" };
    const b = c.bindingRef !== undefined ? deps.cloudBinding(c.bindingRef) : undefined;
    if (!b || b.reach !== "cloud" || b.bindingRef !== c.bindingRef || b.space !== c.space || b.state !== "on" || !b.hook) {
      audit(`no_binding ${c.provider}${b ? ` ${b.bindingId}` : ""}`);
      return { code: "no_binding" };
    }
    return hold(envelope, { claims: c, binding: b });
  };

  const onPushDelivered = async (envelope: string, body: Buffer): Promise<void> => {
    const h = held.get(envelope);
    if (!h) return;
    held.delete(envelope);
    if (!h.binding) {
      try { await deps.pair?.(h.claims, body); } catch { audit("pair_failed"); }
      return;
    }
    const b = h.binding;
    const requestId = deps.openRequest(b.pluginId, b.hook!, b.bindingId, CLOUD_HEADERS, body, "cloud");
    try {
      await deps.hookRequest(b.pluginId, { path: b.hook!, bindingRef: b.bindingRef, ...(requestId !== undefined ? { requestId } : {}), headers: { ...CLOUD_HEADERS }, body: body.toString("base64") });
      audit(`delivered ${b.pluginId} ${b.bindingId} via:cloud`);
    } catch {
      audit(`hook_failed ${b.pluginId} ${b.bindingId} via:cloud`);
    }
  };

  const onPushDropped = (envelope: string, why: string): void => {
    if (!held.delete(envelope)) return;
    audit(`done_lost ${why}`);
  };

  return { onPush, onPushDelivered, onPushDropped, heldCount: () => held.size };
}
