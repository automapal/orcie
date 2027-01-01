// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §3): what the approval form has ticked. Pure state,
// so the untick rules are tested without a DOM. Everything starts ticked; the plugin gets only what stays ticked.
import type { PluginGrants, PluginManifest, PluginPorts } from "./contract";

/** One checkbox's `data-grant`: `port:signin:<id>`, `port:notify:<id>`, `port:hooks:<path>`, `port:channels:<id>`, `net:<host>`, `secret:<NAME>`, `people:link`. */
export type GrantKey = string;

export interface GrantState {
  readonly on: ReadonlySet<GrantKey>;
  /** Slots unticked because a host they need was unticked: slot key → that host (shown as `secretNeedsHost`). */
  readonly autoOff: ReadonlyMap<GrantKey, string>;
}

export const portKey = (kind: keyof PluginPorts, id: string): GrantKey => `port:${kind}:${id}`;
export const netKey = (host: string): GrantKey => `net:${host}`;
export const secretKey = (name: string): GrantKey => `secret:${name}`;
export const PEOPLE_LINK: GrantKey = "people:link";
/** #1601 slice 4a [automapal-orcie-fe-3] (plugin-agent-ports.md §3, §4): a `messages` entry, its "as linked members" tick (only for an
 *  entry whose `as` has `member`), and one plugin tool. All ticked by default, like every grant; they stay out of `grants` (§3.1). */
export const msgKey = (id: string): GrantKey => `port:messages:${id}`;
export const msgMemberKey = (id: string): GrantKey => `port:messages:${id}:member`;
export const toolKey = (name: string): GrantKey => `tool:${name}`;

/** Every grant the manifest asks for, in the form's order. */
export function allGrantKeys(m: PluginManifest): GrantKey[] {
  return [
    ...(m.ports.signin ?? []).map((e) => portKey("signin", e.id)),
    ...(m.ports.notify ?? []).map((e) => portKey("notify", e.id)),
    ...(m.ports.hooks ?? []).map((h) => portKey("hooks", h.path)),
    ...(m.ports.messages ?? []).flatMap((e) => [msgKey(e.id), ...(e.as.includes("member") ? [msgMemberKey(e.id)] : [])]),
    ...(m.ports.channels ?? []).map((e) => portKey("channels", e.id)),
    ...(m.tools ?? []).map((t) => toolKey(t.name)),
    ...m.net.map(netKey),
    ...(m.secrets ?? []).map((s) => secretKey(s.name)),
    ...((m.people ?? []).includes("link") ? [PEOPLE_LINK] : []),
  ];
}

export function initialGrants(m: PluginManifest): GrantState {
  return { on: new Set(allGrantKeys(m)), autoOff: new Map() };
}

/**
 * Tick or untick one grant. Unticking a host unticks the slots that send to it (a slot's value may only go to its hosts, so a
 * slot without one of them would be useless); ticking a slot ticks its hosts again. A slot ticked by hand loses its note.
 */
export function setGrant(m: PluginManifest, s: GrantState, key: GrantKey, tick: boolean): GrantState {
  const on = new Set(s.on);
  const autoOff = new Map(s.autoOff);
  if (!allGrantKeys(m).includes(key)) return s;
  if (tick) {
    on.add(key);
    autoOff.delete(key);
    const slot = (m.secrets ?? []).find((x) => secretKey(x.name) === key);
    for (const h of slot?.hosts ?? []) on.add(netKey(h));
    // #1662 §3.4 [automapal-orcie-fe-3]: a channel entry with a `hook` needs that hook granted (the server refuses it otherwise).
    const ch = (m.ports.channels ?? []).find((e) => portKey("channels", e.id) === key);
    if (ch?.hook) on.add(portKey("hooks", ch.hook));
  } else {
    on.delete(key);
    autoOff.delete(key);
    if (key.startsWith("port:hooks:")) {
      const path = key.slice("port:hooks:".length);
      for (const e of m.ports.channels ?? []) {
        const k = portKey("channels", e.id);
        if (e.hook === path && on.has(k)) { on.delete(k); autoOff.set(k, path); }
      }
    }
    if (key.startsWith("net:")) {
      const host = key.slice(4);
      for (const x of m.secrets ?? []) {
        const k = secretKey(x.name);
        if (x.hosts?.includes(host) && on.has(k)) { on.delete(k); autoOff.set(k, host); }
      }
    }
  }
  return { on, autoOff };
}

/**
 * #1518 [automapal-orcie-fe-2]: the same host → slot rule on an update card, where only the new grants (`keys`) have checkboxes.
 * Unticking a new host unticks the new slots that send to it; ticking such a slot ticks its hosts again when they are new too
 * (a host already approved stays granted, so there is nothing to tick).
 */
export function setNewGrant(keys: readonly GrantKey[], slots: readonly { name: string; hosts?: readonly string[] }[], s: GrantState, key: GrantKey, tick: boolean): GrantState {
  if (!keys.includes(key)) return s;
  const on = new Set(s.on);
  const autoOff = new Map(s.autoOff);
  autoOff.delete(key);
  if (tick) {
    on.add(key);
    const slot = slots.find((x) => secretKey(x.name) === key);
    for (const h of slot?.hosts ?? []) if (keys.includes(netKey(h))) on.add(netKey(h));
  } else {
    on.delete(key);
    if (key.startsWith("net:")) {
      const host = key.slice(4);
      for (const x of slots) {
        const k = secretKey(x.name);
        if (keys.includes(k) && x.hosts?.includes(host) && on.has(k)) { on.delete(k); autoOff.set(k, host); }
      }
    }
  }
  return { on, autoOff };
}

/** The approval's `grants`: only what is ticked; a port kind with nothing ticked is left out. */
export function toGrants(m: PluginManifest, s: GrantState): PluginGrants {
  const signin = (m.ports.signin ?? []).filter((e) => s.on.has(portKey("signin", e.id)));
  const notify = (m.ports.notify ?? []).filter((e) => s.on.has(portKey("notify", e.id)));
  const hooks = (m.ports.hooks ?? []).filter((h) => s.on.has(portKey("hooks", h.path)));
  // #1662 §11 [automapal-orcie-fe-3]: a ticked channel entry goes in `grants`; approving makes no binding.
  const channels = (m.ports.channels ?? []).filter((e) => s.on.has(portKey("channels", e.id)));
  return {
    ports: { ...(signin.length ? { signin } : {}), ...(notify.length ? { notify } : {}), ...(hooks.length ? { hooks } : {}),
      ...(channels.length ? { channels } : {}) },
    net: m.net.filter((h) => s.on.has(netKey(h))),
    secrets: (m.secrets ?? []).filter((x) => s.on.has(secretKey(x.name))).map((x) => x.name),
    people: s.on.has(PEOPLE_LINK) ? ["link"] : [],
  };
}

/** The approval's `secrets`: values of ticked slots that were filled in. Values typed into an unticked slot are dropped. */
export function secretValues(m: PluginManifest, s: GrantState, read: (name: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of m.secrets ?? []) {
    if (!s.on.has(secretKey(x.name))) continue;
    const v = read(x.name);
    if (v !== "") out[x.name] = v;
  }
  return out;
}

/** §3: a ticked sign-in port without `people:link` can't sign anyone in, so the form says so. */
export function peopleOffNote(m: PluginManifest, s: GrantState): boolean {
  return (m.people ?? []).includes("link") && !s.on.has(PEOPLE_LINK) && (m.ports.signin ?? []).some((e) => s.on.has(portKey("signin", e.id)));
}
