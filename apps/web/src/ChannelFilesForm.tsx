// #1794 slice 5a [automapal-orcie-fe-2] (docs/design/d1794-channel-files.md §2, §4.2, §6.1, §9): a binding's Files panel on the
// Channels page. "Files from the group" with its size cap and type list (held types can be let in), and "Files to the group" behind
// its warning; the server makes files out owner-only with two-step. fe-3's held files list (slice 5b) goes in the held slot.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Api, PluginRow } from "./api";
import { PLUGIN_CHANNEL_FILE_TYPES, channelFileTypeClass, type PluginChatChannelFiles } from "./contract";
import { useT } from "./i18n";
import { cutText, type ChannelBinding } from "./channelBindings";
import { capMax, capOf, capText, defaultBindingFiles } from "./channelFiles";
import type { PluginNote } from "./PluginManage";
import { HeldFilesList } from "./HeldFilesList"; // #1794 slice 5b [automapal-orcie-fe-3]: the held files list, in fe-2's slot

const escape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };
const TYPES: readonly string[] = [...PLUGIN_CHANNEL_FILE_TYPES.in, ...PLUGIN_CHANNEL_FILE_TYPES.held, ...PLUGIN_CHANNEL_FILE_TYPES.blocked];
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((t) => b.includes(t));

export function ChannelFilesForm({ api, row, b, files, first, close, run, put, onNote, busy }: {
  api: Api; row: PluginRow; b: ChannelBinding; files: PluginChatChannelFiles; first: { current: HTMLElement | null }; close: () => void;
  run: (f: () => Promise<void>) => Promise<void>; put: (b: ChannelBinding) => void; onNote: (n: PluginNote | undefined) => void; busy: boolean;
}) {
  const tr = useT();
  const id = useId();
  const was = b.files ?? defaultBindingFiles(files);
  const max = capMax(files);
  const [filesIn, setIn] = useState(was.in);
  const [filesOut, setOut] = useState(was.out);
  const [cap, setCap] = useState(capText(Math.min(was.maxBytes, max)));
  const [letIn, setLetIn] = useState<readonly string[]>(was.letIn);
  const [asking, setAsking] = useState(false);
  const capRef = useRef<HTMLInputElement>(null);
  const outRef = useRef<HTMLInputElement>(null);
  const yesRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asking) yesRef.current?.focus(); }, [asking]);
  const bytes = capOf(cap, max);
  const capBad = files.in && filesIn && bytes === undefined;
  const stop = () => { setAsking(false); outRef.current?.focus(); };
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    if (asking) { yesRef.current?.focus(); return; }
    if (capBad) { capRef.current?.focus(); return; }
    void run(async () => {
      const changed = {
        ...(files.in && filesIn !== was.in ? { in: filesIn } : {}),
        ...(files.out && filesOut !== was.out ? { out: filesOut } : {}),
        ...(files.in && filesIn && bytes !== undefined && bytes !== was.maxBytes ? { maxBytes: bytes } : {}),
        ...(files.in && filesIn && !sameSet(letIn, was.letIn) ? { letIn } : {}),
      };
      const r = Object.keys(changed).length ? await api.editChannelBinding(row.id, b.bindingId, { files: changed }) : b;
      put(r);
      onNote({ id: `${row.id}/channels/${b.bindingId}`, text: tr("plugins.channels.saved", { label: cutText(r.groupLabel, 40) }), alert: false });
      close();
    });
  };
  const toggleLetIn = (t: string, on: boolean) => setLetIn((l) => (on ? (l.includes(t) ? l : [...l, t]) : l.filter((x) => x !== t)));
  return (
    <form className="mcp-endpoint-form plugins-channel-files" data-testid="plugins-channel-files-form" noValidate onKeyDown={escape(close)} onSubmit={save}>
      {files.in ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.channels.filesInLegend")}</legend>
          <label className="check"><input type="checkbox" role="switch" data-testid="plugins-channel-files-in-switch" checked={filesIn}
            ref={(el) => { first.current = el; }} onChange={(ev) => setIn(ev.currentTarget.checked)} /><span>{tr("plugins.channels.filesIn")}</span></label>
          {filesIn ? (
            <>
              <label className="vault-field">{tr("plugins.channels.filesCap")}
                <input data-testid="plugins-channel-files-cap" ref={capRef} value={cap} inputMode="decimal" maxLength={7}
                  aria-invalid={capBad || undefined} aria-describedby={`${id}-cap`} onChange={(ev) => setCap(ev.currentTarget.value)} /></label>
              <p className={capBad ? "error" : "admin-sub"} id={`${id}-cap`} data-testid="plugins-channel-files-cap-hint">
                {tr("plugins.channels.filesCapHint", { max: capText(max) })}</p>
              <fieldset className="plugins-grants plugins-channel-files-types" data-testid="plugins-channel-files-types">
                <legend>{tr("plugins.channels.filesTypes")}</legend>
                <ul className="plugins-channel-files-type-list">
                  {TYPES.map((t) => {
                    const cls = channelFileTypeClass(t);
                    const on = letIn.includes(t);
                    return (
                      <li key={t} data-testid="plugins-channel-files-type" data-type={t} data-class={cls} data-let-in={cls === "held" ? String(on) : undefined}>
                        <code>{t}</code>{" "}
                        {cls === "held" ? (
                          <span className="row">
                            <label className="check"><input type="radio" name={`${id}-${t}`} data-testid="plugins-channel-files-hold" checked={!on}
                              onChange={() => toggleLetIn(t, false)} /><span>{tr("plugins.channels.filesTypeHold")}</span></label>
                            <label className="check"><input type="radio" name={`${id}-${t}`} data-testid="plugins-channel-files-letin" checked={on}
                              onChange={() => toggleLetIn(t, true)} /><span>{tr("plugins.channels.filesTypeLetIn")}</span></label>
                          </span>
                        ) : <span className="admin-sub">{tr(cls === "in" ? "plugins.channels.filesTypeIn" : "plugins.channels.filesTypeBlocked")}</span>}
                      </li>
                    );
                  })}
                </ul>
                {letIn.length ? <p className="admin-sub" role="note" data-testid="plugins-channel-files-types-noscan">{tr("plugins.channels.filesNoScan")}</p> : null}
              </fieldset>
            </>
          ) : null}
          {/* #617 [automapal-orcie-fe-3]: min-width 0, so a wide held list can never stretch the form past its edge. */}
          <div className="plugins-channel-files-held" data-testid="plugins-channel-files-held-slot"><HeldFilesList api={api} bindingId={b.bindingId} /></div>
        </fieldset>
      ) : null}
      {files.out ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.channels.filesOutLegend")}</legend>
          <label className="check"><input type="checkbox" role="switch" data-testid="plugins-channel-files-out-switch" checked={filesOut || asking}
            ref={(el) => { outRef.current = el; if (!files.in) first.current = el; }}
            onChange={(ev) => { if (ev.currentTarget.checked) setAsking(true); else { setAsking(false); setOut(false); } }} />
            <span>{tr("plugins.channels.filesOut")}</span></label>
          {asking ? (
            <div className="confirm-card" role="note" data-testid="plugins-channel-files-out-warn" onKeyDown={escape(stop)}>
              <p>{tr("plugins.channels.filesOutWarn")}</p>
              <p className="admin-sub">{tr("plugins.channels.filesNoScan")}</p>
              <div className="row">
                <button type="button" data-testid="plugins-channel-files-out-no" onClick={stop}>{tr("common.cancel")}</button>
                <button type="button" className="danger" ref={yesRef} data-testid="plugins-channel-files-out-yes"
                  onClick={() => { setAsking(false); setOut(true); outRef.current?.focus(); }}>{tr("plugins.channels.filesOutYes")}</button>
              </div>
            </div>
          ) : null}
        </fieldset>
      ) : null}
      <div className="row">
        <button type="submit" data-testid="plugins-channel-files-save" aria-disabled={busy || capBad || asking || undefined}>{tr("plugins.channels.save")}</button>
        <button type="button" onClick={close}>{tr("common.cancel")}</button>
      </div>
    </form>
  );
}
