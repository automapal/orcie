// D75, Settings → Docker VM: the shared VM all agents run in (Colima on a Mac). Any owner session sees the warnings and the free
// disk, so a filling disk is never missed; the sizes, the limits and Resize need two-step sign-in (the server leaves `detail` out
// otherwise). A resize restarts the VM, so it is confirmed first, naming everything else it stops, then followed until it ends.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { VmSize, VmStatus, VmWarning } from "./contract";
import { alsoStopsText } from "./vm";

export const VM_POLL_MS = 5_000;
export const VM_SLOW_MS = 5 * 60_000;

const gib = (n: number) => `${Math.round(n * 10) / 10} GB`;

const sameSize = (a: VmSize, b: VmSize) => a.cpus === b.cpus && a.memGiB === b.memGiB && a.diskGiB === b.diskGiB;

/**
 * Where the steppers start: the VM's size rounded down to whole numbers, as the server reads them (a value equal to the rounded-down
 * size means "keep as is"). A size above recommendedMax starts where it is, so a disk-only change keeps it (backend, D75).
 */
export function startSize(cur: VmSize): VmSize {
  return { cpus: Math.max(1, Math.floor(cur.cpus)), memGiB: Math.max(1, Math.floor(cur.memGiB)), diskGiB: Math.floor(cur.diskGiB) };
}

/** The plain words for each warning; the free disk goes into the low-disk one. */
export function vmWarningText(w: VmWarning, s: Pick<VmStatus, "diskFreeGiB">): string {
  if (w === "low_disk") return `The Docker disk is almost full: ${gib(s.diskFreeGiB)} free. Agents can fail to start or to save files. Free some space, or give the VM a bigger disk.`;
  if (w === "mem_near_vm") return "Agents are using nearly all of the Docker VM's memory. They may slow down or be stopped.";
  return "Together, your agents may use more CPU or memory than the Docker VM has.";
}

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
    // The server sends 2fa_required everywhere (QA); the older contract spelling is kept until the contract changes with it.
    if (e.code === "2fa_required" || e.code === "twofa_required") return "Turn on two-step sign-in to resize the VM.";
    if (e.code === "no_change") return "The VM already has this size. The page has been refreshed.";
    if (e.code === "busy") return "A resize is already running. Wait for it to finish.";
    if (e.code === "not_resizable") return "Orcie can only resize a Colima VM. Resize this one in your Docker app.";
    if (e.code === "disk_shrink") return "The disk can only grow, not shrink.";
    if (e.code === "bad_size") return "That size isn't allowed on this Mac. Pick whole numbers up to the recommended maximum.";
  }
  return "That didn't work. Try again.";
}

/** The warnings as banners; shown in Settings and on Home. Renders nothing without warnings. */
export function VmWarnings({ status, testId = "vm-warnings" }: { status: VmStatus | undefined; testId?: string }) {
  if (!status || status.warnings.length === 0) return null;
  return (
    <div className="vm-warnings" data-testid={testId} role="alert">
      {status.warnings.map((w) => <p key={w} className="vm-warning" data-testid={`vm-warning-${w.replace(/_/g, "-")}`}>{vmWarningText(w, status)}</p>)}
    </div>
  );
}

function Stepper({ label, unit, value, min, cap, onChange, testId, now }: { label: string; unit: string; value: number; min: number; cap: number; onChange: (n: number) => void; testId: string; now?: number }) {
  // Up to the recommended maximum, or the size it has now if that is already above it. Above the maximum the only values are
  // "as now" and the maximum: − jumps from now to the maximum and + back, so no in-between value can get `bad_size` (QA on a645231).
  const max = Math.max(cap, now ?? 0);
  return (
    <div className="vm-stepper" data-testid={testId}>
      <span className="vm-stepper-label">{label}</span>
      <button type="button" aria-label={`Less ${label.toLowerCase()}`} data-testid={`${testId}-less`} disabled={value <= min} onClick={() => onChange(value > cap ? cap : value - 1)}>−</button>
      <output data-testid={`${testId}-value`} aria-live="polite">{value} {unit}</output>
      <button type="button" aria-label={`More ${label.toLowerCase()}`} data-testid={`${testId}-more`} disabled={value >= max} onClick={() => onChange(value >= cap && now !== undefined && now > cap ? now : value + 1)}>+</button>
      <span className="admin-sub">up to {cap}</span>
      {now !== undefined && now > cap ? <span className="admin-sub" data-testid={`${testId}-above`}>Now {now}{unit ? ` ${unit}` : ""}, above the recommended maximum of {cap}. It stays as is unless you lower it.</span> : null}
    </div>
  );
}

export function VmSection({ api, onSignedOut, onNeedTwoFactor, pollMs = VM_POLL_MS, slowMs = VM_SLOW_MS }: {
  api: Pick<Api, "vmStatus" | "vmResize">; onSignedOut: () => void; onNeedTwoFactor?: (() => void) | undefined; pollMs?: number; slowMs?: number;
}) {
  const [s, setS] = useState<VmStatus | undefined>(undefined);
  // The owner's pick, tied to the VM size it was made from: a new size (after a resize) starts the steppers over, without an
  // effect that could run after a click and wipe it.
  const [picked, setPicked] = useState<{ from: string; size: VmSize } | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // Set when this page started a resize: the poll follows it until "ok" or "failed", and says so.
  const [following, setFollowing] = useState(false);
  const [slow, setSlow] = useState(false);
  const startedAt = useRef(0);
  // A resize counts as done only once this page has seen "restarting", or the VM reports the size that was sent: an "ok" from
  // before the restart began (it starts at `restartAt`) is not the end of it (QA on ba3b4da).
  const sawRestart = useRef(false);
  const sent = useRef<VmSize | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const v = await api.vmStatus();
      setS(v);
      return v;
    } catch (e) {
      if (e instanceof SignedOutError) onSignedOut();
      return undefined; // during a restart the server may not answer for a moment; the next poll tries again
    }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  // The steppers start at the VM's size, and reset when the size changes (after a resize).
  const cur = s?.detail?.vm;
  // Until the owner picks, the steppers show the VM's own size (in the same render as the sizes, never a beat later).
  const from = cur ? `${cur.cpus}/${cur.memGiB}/${cur.diskGiB}` : "";
  const want = picked && picked.from === from ? picked.size : cur ? startSize(cur) : undefined;
  const setWant = (size: VmSize) => setPicked({ from, size });
  // Whole numbers inside the allowed range, so an odd size from the runtime (7.8 GB) can't make every resize `bad_size` (QA on ba3b4da).

  const restarting = s?.state === "restarting" || following;
  useEffect(() => {
    if (!restarting || pollMs <= 0) return;
    const t = setInterval(() => {
      void load().then((v) => {
        if (!following || !v) return;
        if (v.state === "restarting") sawRestart.current = true;
        const reached = sent.current !== undefined && v.detail !== undefined && sameSize(v.detail.vm, sent.current);
        if (v.state === "ok" && (sawRestart.current || reached)) { setFollowing(false); setSlow(false); setNote({ ok: true, text: "The Docker VM restarted with its new size. Agents start again with their next turn." }); }
        else if (v.state === "failed") { setFollowing(false); setSlow(false); setNote({ ok: false, text: `Resizing didn't finish: ${v.reason ?? "the VM didn't come back in time"}.` }); }
        else if (Date.now() - startedAt.current >= slowMs) setSlow(true);
      });
    }, pollMs);
    return () => clearInterval(t);
  }, [restarting, following, pollMs, slowMs, load]);

  async function resize() {
    if (!want) return;
    setBusy(true); setNote(undefined);
    try {
      sawRestart.current = false; sent.current = want;
      await api.vmResize(want);
      setConfirming(false); setFollowing(true); setSlow(false); startedAt.current = Date.now();
      setS((o) => (o ? { ...o, state: "restarting" } : o));
    } catch (e) {
      if (e instanceof SignedOutError) onSignedOut();
      else {
        setNote({ ok: false, text: refusal(e) });
        // The size changed under the owner: show what it is now.
        if (e instanceof ApiError && e.code === "no_change") { setConfirming(false); void load(); }
      }
    } finally { setBusy(false); }
  }

  if (!s) return null;
  const d = s.detail;
  const changed = d !== undefined && want !== undefined && !sameSize(want, startSize(d.vm));
  return (
    <div className="pair-section" data-testid="vm-section">
      <h2>Docker VM</h2>
      <p className="admin-sub">Every agent runs in this one machine on your Mac. {gib(s.diskFreeGiB)} of disk free.</p>
      <VmWarnings status={s} />
      {restarting ? (
        <p className="admin-ok" role="status" data-testid="vm-restarting">{slow
          ? <>Still restarting… <button type="button" className="link" data-testid="vm-retry" onClick={() => { startedAt.current = Date.now(); setSlow(false); void load(); }}>Check again</button></>
          : "Restarting the Docker VM. Agents pause until it's back; this page updates by itself."}</p>
      ) : s.state === "failed" && !note ? <p className="error" role="alert" data-testid="vm-failed">The last resize didn't finish{s.reason ? `: ${s.reason}` : ""}.</p> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="vm-note">{note.text}</p> : null}
      {!d ? (
        <p data-testid="vm-2fa">Turn on two-step sign-in to see the full sizes and to resize.{onNeedTwoFactor
          ? <> <button type="button" className="link" data-testid="vm-2fa-setup" onClick={onNeedTwoFactor}>Set up two-step sign-in</button></> : null}</p>
      ) : (
        <>
          <dl className="vm-facts" data-testid="vm-facts">
            <dt>This Mac</dt><dd>{d.host.cpus} CPUs, {gib(d.host.memGiB)} memory</dd>
            <dt>Docker VM</dt><dd>{d.vm.cpus} CPUs, {gib(d.vm.memGiB)} memory ({gib(d.vm.memUsedGiB)} in use), {gib(d.vm.diskGiB)} disk ({gib(d.vm.diskUsedGiB)} used)</dd>
            <dt>All agents' limits</dt><dd>{d.agentsCeiling.cpus} CPUs, {gib(d.agentsCeiling.memGiB)} memory (the most they may use, not what they use)</dd>
          </dl>
          {s.runtime !== "colima" ? <p className="admin-sub" data-testid="vm-not-colima">Orcie can only resize a Colima VM. Resize this one in your Docker app.</p> : want ? (
            <>
              <Stepper label="CPUs" unit="" value={want.cpus} min={1} cap={Math.floor(d.recommendedMax.cpus)} now={Math.floor(d.vm.cpus)} onChange={(cpus) => setWant({ ...want, cpus })} testId="vm-cpus" />
              <Stepper label="Memory" unit="GB" value={want.memGiB} min={1} cap={Math.floor(d.recommendedMax.memGiB)} now={Math.floor(d.vm.memGiB)} onChange={(memGiB) => setWant({ ...want, memGiB })} testId="vm-mem" />
              <Stepper label="Disk" unit="GB" value={want.diskGiB} min={Math.floor(d.vm.diskGiB)} cap={Math.floor(d.recommendedMax.diskGiB)} now={Math.floor(d.vm.diskGiB)} onChange={(diskGiB) => setWant({ ...want, diskGiB })} testId="vm-disk" />
              <p className="admin-sub">Suggested for this Mac: {d.defaults.cpus} CPUs, {d.defaults.memGiB} GB memory, {d.defaults.diskGiB} GB disk. The disk can only grow.</p>
              {confirming ? (
                <div className="error" role="alert" data-testid="vm-confirm">
                  <p>Resizing restarts the Docker VM. Every agent's running turn and browser stop, and so does everything else in it:</p>
                  {d.alsoStops.length > 0
                    ? <ul data-testid="vm-also-stops">{d.alsoStops.map((x) => <li key={`${x.kind}:${x.name}`}>{alsoStopsText(x)}</li>)}</ul>
                    : <p data-testid="vm-also-stops-none">Nothing else runs in it.</p>}
                  <div className="row">
                    <button type="button" className="primary" data-testid="vm-resize-now" disabled={busy} onClick={() => void resize()}>{busy ? "Resizing…" : "Restart and resize"}</button>
                    <button type="button" data-testid="vm-resize-cancel" onClick={() => setConfirming(false)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="row"><button type="button" data-testid="vm-resize" disabled={!changed || restarting} onClick={() => { setNote(undefined); setConfirming(true); }}>Resize…</button></div>
              )}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

/** D75, Home: the VM's warnings for the owner, with a way to Settings. Asks again every ten minutes while Home is open. */
export function VmHomeBanner({ api, onOpenSettings, everyMs = 10 * 60_000 }: { api: Pick<Api, "vmStatus">; onOpenSettings?: (() => void) | undefined; everyMs?: number }) {
  const [s, setS] = useState<VmStatus | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const get = () => { Promise.resolve().then(() => api.vmStatus()).then((v) => { if (alive) setS(v); }).catch(() => undefined); };
    get();
    const t = everyMs > 0 ? setInterval(get, everyMs) : undefined;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [api, everyMs]);
  if (!s || s.warnings.length === 0) return null;
  return (
    <div className="notice vm-home" data-testid="vm-home-banner">
      <VmWarnings status={s} testId="vm-home-warnings" />
      {onOpenSettings ? <button type="button" className="gs-action" data-testid="vm-home-open" onClick={onOpenSettings}>Open Docker VM settings</button> : null}
    </div>
  );
}
