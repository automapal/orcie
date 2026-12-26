// D75, Settings → Docker VM: the shared VM all agents run in (Colima on a Mac). Any owner session sees the warnings and the free
// disk, so a filling disk is never missed; the sizes, the limits and Resize need two-step sign-in (the server leaves `detail` out
// otherwise). A resize restarts the VM, so it is confirmed first, naming everything else it stops, then followed until it ends.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { tryAgainText } from "./notEncrypted";
import { ApiError, SignedOutError, type Api } from "./api";
import type { VmSize, VmStatus, VmWarning } from "./contract";
import { alsoStopsText } from "./vm";
import { getLocale, t, useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";
import { onEscape } from "./Providers";

export const VM_POLL_MS = 5_000;
export const VM_SLOW_MS = 5 * 60_000;

const gib = (n: number) => t("settings.vm.gb", { n: Math.round(n * 10) / 10 });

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
  if (w === "low_disk") return t("settings.vm.warn.lowDisk", { free: gib(s.diskFreeGiB) });
  if (w === "mem_near_vm") return t("settings.vm.warn.mem");
  if (w === "host_mem_tight") return t("settings.vm.warn.hostMem");
  return t("settings.vm.warn.overcommit");
}

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "no_change") return t("settings.vm.err.noChange");
    if (e.code === "busy") return t("settings.vm.err.busy");
    if (e.code === "not_resizable") return t("settings.vm.err.notResizable");
    if (e.code === "disk_shrink") return t("settings.vm.err.diskShrink");
    if (e.code === "bad_size") return t("settings.vm.err.badSize");
  }
  return tryAgainText(e);
}

/** The warnings as banners; shown in Settings and on Home. Renders nothing without warnings. */
export function VmWarnings({ status, testId = "vm-warnings" }: { status: VmStatus | undefined; testId?: string }) {
  useT(); // re-render in the new language (vmWarningText reads it)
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
  const tr = useT();
  const max = Math.max(cap, now ?? 0);
  // English says "Less memory"; other languages keep the label as it is.
  const what = getLocale() === "en" ? label.toLowerCase() : label;
  // #308 [automapal-orcie-fe-2]: one named group per size; − and + at their limit are aria-disabled, so pressing + up to the cap
  // keeps focus on it instead of dropping it to the page.
  const id = useId();
  const above = now !== undefined && now > cap;
  const atMin = value <= min, atMax = value >= max;
  return (
    <div className="vm-stepper" data-testid={testId} role="group" aria-labelledby={`${id}-label`} aria-describedby={above ? `${id}-cap ${id}-above` : `${id}-cap`}>
      <span className="vm-stepper-label" id={`${id}-label`}>{label}</span>
      <button type="button" aria-label={tr("settings.vm.less", { what })} data-testid={`${testId}-less`} aria-disabled={atMin} onClick={() => { if (!atMin) onChange(value > cap ? cap : value - 1); }}>−</button>
      <output data-testid={`${testId}-value`} aria-live="polite">{value} {unit}</output>
      <button type="button" aria-label={tr("settings.vm.more", { what })} data-testid={`${testId}-more`} aria-disabled={atMax} onClick={() => { if (!atMax) onChange(value >= cap && now !== undefined && now > cap ? now : value + 1); }}>+</button>
      <span className="admin-sub" id={`${id}-cap`}>{tr("settings.vm.upTo", { cap })}</span>
      {above ? <span className="admin-sub" id={`${id}-above`} data-testid={`${testId}-above`}>{tr("settings.vm.above", { now, unit: unit ? ` ${unit}` : "", cap })}</span> : null}
    </div>
  );
}

export function VmSection({ api, onSignedOut, pollMs = VM_POLL_MS, slowMs = VM_SLOW_MS }: {
  api: Pick<Api, "vmStatus" | "vmResize">; onSignedOut: () => void; pollMs?: number; slowMs?: number;
}) {
  const tr = useT();
  const [s, setS] = useState<VmStatus | undefined>(undefined);
  // The owner's pick, tied to the VM size it was made from: a new size (after a resize) starts the steppers over, without an
  // effect that could run after a click and wipe it.
  const [picked, setPicked] = useState<{ from: string; size: VmSize } | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const focusAfter = useFocusAfter();
  const id = useId();
  const [loaded, setLoaded] = useState(false);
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
    } finally { setLoaded(true); }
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
    // [automapal-orcie-frontend] The restarting line goes when the restart ends, and focus on it (or on Check again) with it:
    // focus goes to the line that says how it ended. Check again also hides itself, so focus goes back to the restarting line.
    const timer = setInterval(() => {
      void load().then((v) => {
        if (!following || !v) return;
        if (v.state === "restarting") sawRestart.current = true;
        const reached = sent.current !== undefined && v.detail !== undefined && sameSize(v.detail.vm, sent.current);
        if (v.state === "ok" && (sawRestart.current || reached)) { setFollowing(false); setSlow(false); setNote({ ok: true, text: t("settings.vm.done") }); focusAfter({ testid: "vm-note" }); }
        else if (v.state === "failed") { setFollowing(false); setSlow(false); setNote({ ok: false, text: t("settings.vm.failed", { reason: v.reason ?? t("settings.vm.failed.timeout") }) }); focusAfter({ testid: "vm-note" }); }
        else if (Date.now() - startedAt.current >= slowMs) setSlow(true);
      });
    }, pollMs);
    return () => clearInterval(timer);
  }, [restarting, following, pollMs, slowMs, load, focusAfter]);

  async function resize() {
    if (!want || busyRef.current) return;
    busyRef.current = true; setBusy(true); setNote(undefined);
    try {
      sawRestart.current = false; sent.current = want;
      await api.vmResize(want);
      // #304 [automapal-orcie-fe-2]: the card goes away; focus goes to the "restarting" line (Resize is off until it ends).
      setConfirming(false); setFollowing(true); setSlow(false); startedAt.current = Date.now(); focusAfter({ testid: "vm-restarting" });
      setS((o) => (o ? { ...o, state: "restarting" } : o));
    } catch (e) {
      if (e instanceof SignedOutError) onSignedOut();
      else {
        setNote({ ok: false, text: refusal(e) });
        // The size changed under the owner: show what it is now.
        if (e instanceof ApiError && e.code === "no_change") { setConfirming(false); focusAfter({ testid: "vm-note" }); void load(); }
      }
    } finally { busyRef.current = false; setBusy(false); }
  }
  const ask = () => { setNote(undefined); setConfirming(true); focusAfter({ testid: "vm-resize-cancel" }); };
  const keep = () => { if (busyRef.current) return; setConfirming(false); focusAfter({ testid: "vm-resize" }); };

  // #308 [automapal-orcie-fe-2]: a status while the first answer is out; nothing if it never comes (as before).
  if (!s) return loaded ? null : <p className="admin-sub" role="status" data-testid="vm-loading">{tr("common.loading")}</p>;
  const d = s.detail;
  const changed = d !== undefined && want !== undefined && !sameSize(want, startSize(d.vm));
  // #257 [automapal-orcie-frontend]: a refusal (or the last failed resize) describes the button it is about, and a status line
  // says "Resizing…" while the request is out (Restart and resize keeps focus, aria-disabled).
  const failed = !restarting && s.state === "failed" && !note;
  const noteErr = note && !note.ok ? `${id}-note` : "";
  const nowWhy = noteErr || undefined;
  const resizeWhy = [!changed || restarting ? `${id}-why` : "", noteErr, failed ? `${id}-failed` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <section className="pair-section" data-testid="vm-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{tr("settings.vm.heading")}</h2>
      <p className="admin-sub">{tr("settings.vm.lead", { free: gib(s.diskFreeGiB) })}</p>
      <VmWarnings status={s} />
      <p className="sr-only" role="status" data-testid="vm-status">{busy ? tr("settings.vm.resizing") : ""}</p>
      {restarting ? (
        <p className="admin-ok" role="status" tabIndex={-1} data-testid="vm-restarting">{slow
          ? <>{tr("settings.vm.stillRestarting")} <button type="button" className="link" data-testid="vm-retry" onClick={() => { startedAt.current = Date.now(); setSlow(false); focusAfter({ testid: "vm-restarting" }); void load(); }}>{tr("settings.vm.checkAgain")}</button></>
          : tr("settings.vm.restarting")}</p>
      ) : s.state === "failed" && !note ? <p className="error" role="alert" id={`${id}-failed`} data-testid="vm-failed">{s.reason ? tr("settings.vm.lastFailedReason", { reason: s.reason }) : tr("settings.vm.lastFailed")}</p> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} id={`${id}-note`} data-testid="vm-note">{note.text}</p> : null}
      {!d ? null : (
        <>
          <dl className="vm-facts" data-testid="vm-facts">
            <dt>{tr("settings.vm.thisMac")}</dt><dd>{tr("settings.vm.host", { cpus: d.host.cpus, mem: gib(d.host.memGiB) })}</dd>
            <dt>{tr("settings.vm.vm")}</dt><dd>{tr("settings.vm.size", { cpus: d.vm.cpus, mem: gib(d.vm.memGiB), memUsed: gib(d.vm.memUsedGiB), disk: gib(d.vm.diskGiB), diskUsed: gib(d.vm.diskUsedGiB) })}</dd>
            <dt>{tr("settings.vm.limits")}</dt><dd>{tr("settings.vm.ceiling", { cpus: d.agentsCeiling.cpus, mem: gib(d.agentsCeiling.memGiB) })}</dd>
            {d.suggestedMemGiB > 0 ? <><dt>{tr("settings.vm.memFor")}</dt><dd data-testid="vm-mem-suggested">{tr("settings.vm.memSuggested", { mem: gib(d.suggestedMemGiB), limits: gib(d.agentsCeiling.memGiB), browsers: d.browsers, vm: gib(d.vm.memGiB) })}</dd></> : null}
            {d.others.length > 0 ? <><dt>{tr("settings.vm.others")}</dt><dd><ul data-testid="vm-others">{d.others.map((o) => <li key={o.name}>{tr("settings.vm.other", { name: o.name, mem: gib(o.memGiB) })} <code>{o.stop}</code></li>)}</ul></dd></> : null}
          </dl>
          {s.runtime !== "colima" ? <p className="admin-sub" data-testid="vm-not-colima">{tr("settings.vm.err.notResizable")}</p> : want ? (
            <>
              <Stepper label={tr("settings.vm.cpus")} unit="" value={want.cpus} min={1} cap={Math.floor(d.recommendedMax.cpus)} now={Math.floor(d.vm.cpus)} onChange={(cpus) => setWant({ ...want, cpus })} testId="vm-cpus" />
              <Stepper label={tr("settings.vm.memory")} unit={tr("settings.vm.unit")} value={want.memGiB} min={1} cap={Math.floor(d.recommendedMax.memGiB)} now={Math.floor(d.vm.memGiB)} onChange={(memGiB) => setWant({ ...want, memGiB })} testId="vm-mem" />
              <Stepper label={tr("settings.vm.disk")} unit={tr("settings.vm.unit")} value={want.diskGiB} min={Math.floor(d.vm.diskGiB)} cap={Math.floor(d.recommendedMax.diskGiB)} now={Math.floor(d.vm.diskGiB)} onChange={(diskGiB) => setWant({ ...want, diskGiB })} testId="vm-disk" />
              <p className="admin-sub">{tr("settings.vm.suggested", { cpus: d.defaults.cpus, mem: d.defaults.memGiB, disk: d.defaults.diskGiB })}</p>
              {confirming ? (
                <div className="error" role="alertdialog" aria-label={tr("settings.vm.resize")} aria-describedby={`${id}-confirm ${id}-stops`} data-testid="vm-confirm" onKeyDown={onEscape(keep)}>
                  <p id={`${id}-confirm`}>{tr("settings.vm.confirm")}</p>
                  {d.alsoStops.length > 0
                    ? <ul id={`${id}-stops`} data-testid="vm-also-stops">{d.alsoStops.map((x) => <li key={`${x.kind}:${x.name}`}>{alsoStopsText(x)}</li>)}</ul>
                    : <p id={`${id}-stops`} data-testid="vm-also-stops-none">{tr("settings.vm.nothingElse")}</p>}
                  <div className="row">
                    <button type="button" className="primary" data-testid="vm-resize-now" aria-disabled={busy} aria-describedby={nowWhy} onClick={() => void resize()}>{tr(busy ? "settings.vm.resizing" : "settings.vm.restartResize")}</button>
                    <button type="button" data-testid="vm-resize-cancel" aria-disabled={busy} onClick={keep}>{tr("common.cancel")}</button>
                  </div>
                </div>
              ) : (
                <div className="row">
                  <button type="button" data-testid="vm-resize" aria-disabled={!changed || restarting} aria-describedby={resizeWhy} onClick={() => { if (changed && !restarting) ask(); }}>{tr("settings.vm.resize")}</button>
                  {!changed || restarting ? <span className="admin-sub" id={`${id}-why`} data-testid="vm-resize-why">{tr(restarting ? "settings.vm.resizeWhy.restarting" : "settings.vm.resizeWhy.same")}</span> : null}
                </div>
              )}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

/** D75, Home: the VM's warnings for the owner, with a way to Settings. Asks again every ten minutes while Home is open. */
export function VmHomeBanner({ api, onOpenSettings, everyMs = 10 * 60_000 }: { api: Pick<Api, "vmStatus">; onOpenSettings?: (() => void) | undefined; everyMs?: number }) {
  const tr = useT();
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
      {onOpenSettings ? <button type="button" className="gs-action" data-testid="vm-home-open" onClick={onOpenSettings}>{tr("settings.vm.openSettings")}</button> : null}
    </div>
  );
}
