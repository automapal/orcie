// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §11, §9): the owner's room header says which chat groups
// are bound to this room ("Connected to G1 sales via Chat bridge"). It is a disclosure button; its panel lists each group with Revoke,
// which asks once in place (no window.confirm) before revoking. Focus moves to the confirm, then back to the badge; a status says
// what happened. Revoked bindings aren't listed; with none left the badge goes away.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "./i18n";
import { useBusy } from "./busy";
import { pluginName } from "./MessageItem";
import { cutText, type RoomChannel } from "./channelBindings";

export function RoomChannelsBadge({ load, onRevoke, onLoaded }: {
  load: () => Promise<readonly RoomChannel[]>;
  onRevoke: (bindingId: string) => Promise<void>;
  /** #2035 §15.6: the live channels, so the header can mark a chat room's default agent without a second fetch. */
  onLoaded?: (channels: readonly RoomChannel[]) => void;
}) {
  const tr = useT();
  const id = useId();
  const [channels, setChannels] = useState<readonly RoomChannel[]>([]);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const badge = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const { start, end, isBusy } = useBusy();
  // App passes a fresh closure each render and keys this by room, so hold it in a ref and fetch on mount (and after a revoke) only.
  const loadRef = useRef(load);
  loadRef.current = load;
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  const got = useCallback((c: readonly RoomChannel[]) => { setChannels(c); loadedRef.current?.(c); }, []);
  // A test's partial Api may lack the route; a sync throw then counts as no channels, like a failed fetch.
  const refresh = useCallback(() => Promise.resolve().then(() => loadRef.current()).then((c) => got(c.filter((x) => x.state !== "revoked")), () => got([])), [got]);
  useEffect(() => { void refresh(); }, [refresh]);
  const panel = useRef<HTMLDivElement>(null);
  // Cancel (or Esc) puts focus back on that group's Revoke button, which the confirm replaced.
  const [back, setBack] = useState<string | undefined>(undefined);
  useEffect(() => { if (asking) confirm.current?.focus(); }, [asking]);
  useEffect(() => {
    if (!back || asking) return;
    panel.current?.querySelector<HTMLElement>(`[data-binding="${back}"] [data-testid=room-channel-revoke]`)?.focus();
    setBack(undefined);
  }, [back, asking]);
  const cancel = () => { setBack(asking); setAsking(undefined); setError(""); };
  const live = channels;
  if (live.length === 0 && status === "") return null;
  const group = (c: RoomChannel) => cutText(c.groupLabel, 40);
  const chat = live.find((c) => c.mode === "room");
  const label = live.length === 1 ? tr("room.channels.badge", { group: group(live[0]!), plugin: pluginName(live[0]!.pluginName) })
    : tr("room.channels.badgeMany", { count: live.length });
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (asking) { e.preventDefault(); cancel(); return; }
    if (!open) return;
    e.preventDefault();
    setOpen(false);
    badge.current?.focus();
  }
  const revoke = (c: RoomChannel) => {
    if (isBusy() || !start()) return;
    setBusy(true); setError(""); setStatus(tr("room.channels.revoking"));
    onRevoke(c.bindingId).then(async () => {
      setAsking(undefined);
      setStatus(tr("room.channels.revoked", { group: group(c) }));
      await refresh();
      badge.current?.focus();
    }, () => {
      setStatus("");
      setError(tr("room.channels.revokeFailed"));
      confirm.current?.focus();
    }).finally(() => { end(); setBusy(false); });
  };
  return (
    <div className="room-channels" data-testid="room-channels" onKeyDown={onKey}>
      {live.length > 0 ? <button ref={badge} type="button" className="room-channel-badge" data-testid="room-channel-badge" title={label} aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={() => { setOpen((o) => !o); setAsking(undefined); setError(""); }}>
        {/* #2035 §15.6: a room a chat group made (a `room` binding) shows its channel as the room's badge. */}
        {chat ? <span className="chat-room-badge" data-testid="chat-room-badge" data-binding={chat.bindingId}>{label}</span> : label}</button> : null}
      {open && live.length > 0 ? (
        <div ref={panel} className="room-channels-panel" id={id} role="group" aria-label={tr("room.channels.list")} data-testid="room-channels-panel">
          <ul>
            {live.map((c) => (
              <li key={c.bindingId} data-testid="room-channel" data-binding={c.bindingId}>
                <span>{tr("room.channels.badge", { group: group(c), plugin: pluginName(c.pluginName) })}</span>
                {asking === c.bindingId ? <span className="room-channel-ask">
                  <span id={`${id}-ask`}>{tr("room.channels.revokeAsk", { group: group(c) })}</span>
                  <button ref={confirm} type="button" className="danger" data-testid="room-channel-revoke-confirm" aria-describedby={`${id}-ask`}
                    aria-disabled={busy} onClick={() => revoke(c)}>{busy ? tr("room.channels.revoking") : tr("room.channels.revokeConfirm")}</button>
                  <button type="button" data-testid="room-channel-revoke-cancel" onClick={cancel}>{tr("common.cancel")}</button>
                </span> : (
                  <button type="button" data-testid="room-channel-revoke" aria-label={tr("room.channels.revokeName", { group: group(c) })}
                    onClick={() => { setAsking(c.bindingId); setError(""); }}>{tr("room.channels.revoke")}</button>
                )}
              </li>
            ))}
          </ul>
          {error ? <p className="error" role="alert" data-testid="room-channel-error">{error}</p> : null}
        </div>
      ) : null}
      <span className="sr-only" role="status" data-testid="room-channel-status">{status}</span>
    </div>
  );
}
