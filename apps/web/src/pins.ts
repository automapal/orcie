// #1639 [automapal-orcie-frontend]: sidebar search matching and the person's pinned rooms.
// Pins are per person and kept on the server (GET/PUT /api/me/pins), in the order they were dragged into. Until a server has
// the route (it answers 404), they are kept in this browser under the person's id, so the feature works before the backend lands.
import { useCallback, useEffect, useRef, useState } from "react";
import { PINS_MAX, type Api } from "./api";
import { isValidId } from "./contract";

/** Folded for a case-insensitive substring match: NFKC (full-width Ａ and ｶ read as A and カ), then lower case. No pinyin. */
export const foldText = (s: string): string => s.normalize("NFKC").toLowerCase();

/** The conversations whose title or any of `names` (the agent behind a DM, the member a member DM belongs to) contains `query`.
 * `query` is the raw text in the box; an empty one keeps everything. */
export function matchConversations<C extends { readonly title: string }>(list: readonly C[], query: string, names: (c: C) => readonly (string | undefined)[] = () => []): C[] {
  const q = foldText(query.trim());
  if (q === "") return [...list];
  return list.filter((c) => foldText(c.title).includes(q) || names(c).some((n) => n !== undefined && foldText(n).includes(q)));
}

/** `ids` with `id` moved by `delta` places (clamped); unchanged when it isn't there. */
export function movePin(ids: readonly string[], id: string, delta: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  return movePinTo(ids, id, Math.max(0, Math.min(ids.length - 1, from + delta)));
}
/** `ids` with `id` put at index `to` (a drop onto another pinned row). */
export function movePinTo(ids: readonly string[], id: string, to: number): string[] {
  const rest = ids.filter((x) => x !== id);
  if (rest.length === ids.length) return [...ids];
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
  return rest;
}

const storeKey = (personId: string | undefined) => `orcie.pins.${personId ?? "me"}`;
function readLocal(personId: string | undefined): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(storeKey(personId)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && isValidId(x)).slice(0, PINS_MAX) : [];
  } catch { return []; }
}
function writeLocal(personId: string | undefined, ids: readonly string[]) {
  try { window.localStorage.setItem(storeKey(personId), JSON.stringify(ids)); } catch { /* storage may be unavailable */ }
}

/** #525: waits before trying a failed GET /api/me/pins again; after the last one, it is tried on window focus. */
export const PINS_RETRY_MS: readonly number[] = [2000, 5000, 15000];

export interface Pins {
  readonly ids: readonly string[];
  /** The server answered: false until the first GET is back (nothing is written before then). */
  readonly loaded: boolean;
  /** The last save failed: the list went back to what it was. */
  readonly failed: boolean;
  /** Saves the whole ordered list. Resolves once it is kept; rejects (after putting the old list back) when the save fails. */
  readonly set: (ids: readonly string[]) => Promise<void>;
}

/** The signed-in person's pins. `personId` changes on an account switch, which reads that person's list. */
export function usePins(api: Pick<Api, "pins" | "setPins">, personId: string | undefined, enabled = true): Pins {
  const [ids, setIds] = useState<readonly string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const local = useRef(false);
  const current = useRef<readonly string[]>([]);
  // [automapal-orcie-frontend] Saving is blocked until a load has succeeded: a PUT replaces the whole list, so saving from an empty
  // or stale start would wipe the pins the person already has on the server.
  const ready = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    ready.current = false;
    setLoaded(false);
    // [automapal-orcie-fe-3] A failed GET is tried again after PINS_RETRY_MS, then on each window focus until one succeeds, so a
    // blip at page load doesn't leave pins unsaveable for the whole visit. It only sets `failed` (no toast), so it can't loop on screen.
    let attempt = 0, inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onFocus: (() => void) | undefined;
    const stopFocus = () => { if (onFocus) window.removeEventListener("focus", onFocus); onFocus = undefined; };
    const load = () => {
      timer = undefined; inFlight = true;
      // An Api without the methods (an older one, or a test double) is treated like a server without the route.
      (typeof api.pins === "function" ? api.pins() : Promise.resolve(undefined)).then((got) => {
        inFlight = false;
        if (!live) return;
        stopFocus();
        local.current = got === undefined;
        const next = got ?? readLocal(personId);
        current.current = next; ready.current = true; setIds(next); setLoaded(true); setFailed(false);
      }, () => {
        inFlight = false;
        if (!live) return;
        setLoaded(true); setFailed(true);
        if (attempt < PINS_RETRY_MS.length) timer = setTimeout(load, PINS_RETRY_MS[attempt++]);
        else if (!onFocus) { onFocus = () => { if (live && !inFlight && !ready.current) load(); }; window.addEventListener("focus", onFocus); }
      });
    };
    load();
    return () => { live = false; if (timer !== undefined) clearTimeout(timer); stopFocus(); };
  }, [api, personId, enabled]);
  const set = useCallback(async (next: readonly string[]) => {
    if (!ready.current) { setFailed(true); throw new Error("pins not loaded"); }
    const before = current.current;
    const want = next.filter((id, i) => isValidId(id) && next.indexOf(id) === i).slice(0, PINS_MAX);
    current.current = want; setIds(want); setFailed(false);
    if (local.current) { writeLocal(personId, want); return; }
    try {
      const kept = typeof api.setPins === "function" ? await api.setPins(want) : undefined;
      if (kept === undefined) { local.current = true; writeLocal(personId, want); return; }
      if (current.current === want) { current.current = kept; setIds(kept); }
    } catch (e) {
      if (current.current === want) { current.current = before; setIds(before); }
      setFailed(true);
      throw e;
    }
  }, [api, personId]);
  return { ids, loaded, failed, set };
}
