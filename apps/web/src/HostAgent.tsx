// D114 in the chat list and the chat: a host agent (Claude Code on the owner's Mac) is tagged "Mac", greyed out while host
// agents are off, and says when its session crashed (it died twice), with Restart through POST /api/agents/:id/restart.
// #195 slice: a host agent linked to an existing tmux session shows that session, can be unlinked (the session keeps
// running), and says plainly when the session is gone (host.link_lost -> state "stopped"). [automapal-orcie-fe-4]
import { useId, useRef, useState } from "react";
import { ApiError, SignedOutError } from "./api";
import type { HostAgentView } from "./contract";
import { t, useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";

/** The words for a host agent, in the chosen language. "Mac" is the machine's name and stays as it is. */
export const HOST_AGENT_TEXT = {
  get tag() { return t("host.tag"); },
  runsIn: (folder: string) => t("host.runsIn", { folder }),
  get off() { return t("host.off"); },
  get crashed() { return t("host.crashed"); },
  get stopped() { return t("host.stopped"); },
  linked: (session: string) => t("host.linked", { session }),
  get noHook() { return t("host.noHook"); },
  get linkLost() { return t("host.linkLost"); },
  get unlink() { return t("host.unlink"); },
  get unlinking() { return t("host.unlinking"); },
  get unlinkHint() { return t("host.unlinkHint"); },
};

/** The row tag's words and hover text. A linked session that vanished reads as stopped too (host.link_lost). */
export function hostTag(h: HostAgentView): { text: string; title: string; warn: boolean } {
  const stopped = h.state === "crashed" || (h.tmuxSession !== undefined && h.state === "stopped");
  const text = h.off ? t("host.tagOff", { tag: HOST_AGENT_TEXT.tag }) : stopped ? t("host.tagStopped", { tag: HOST_AGENT_TEXT.tag }) : HOST_AGENT_TEXT.tag;
  return { text, title: HOST_AGENT_TEXT.runsIn(h.folder), warn: !h.off && stopped };
}

export function hostRestartErrorText(e: unknown): string {
  if (e instanceof ApiError && e.code === "host_agents_off") return HOST_AGENT_TEXT.off;
  return t("host.err.restart");
}

export function hostUnlinkErrorText(e: unknown): string {
  if (e instanceof ApiError && e.code === "host_agents_off") return HOST_AGENT_TEXT.off;
  if (e instanceof ApiError && e.code === "not_linked") return t("host.err.not_linked");
  return t("host.err.unlink");
}

/** Under an owner's chat with a host agent: where it runs, its linked tmux session with Unlink, and off, crashed or
 *  link-lost with Restart/Unlink as they apply. */
export function HostAgentBar({ host, onRestart, onUnlink, onSignedOut }: {
  host: HostAgentView;
  onRestart?: (() => Promise<void>) | undefined;
  /** #195: POST /api/agents/:id/host-unlink; the session itself keeps running. */
  onUnlink?: (() => Promise<void>) | undefined;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState<"restart" | "unlink" | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // [automapal-orcie-fe-3] Restart and Unlink stay focusable while they run (aria-disabled; disabled drops focus to the page) and
  // the ref stops a second press. Once one worked its button goes away, so focus goes to the bar, which is named by its folder line.
  const busyRef = useRef(false);
  const focusAfter = useFocusAfter();
  const folderId = `${useId()}-folder`;
  // #443 [automapal-orcie-fe-4]: a refusal describes the button that failed (it keeps focus, so the reason is read with it), and
  // Unlink's hint (the session keeps running) is its description, not only a hover title.
  const errorId = `${folderId}-error`;
  const hintId = `${folderId}-hint`;
  // #459 [automapal-orcie-fe-4]: Restart is described by why it is there (the crashed line), Unlink by the session it unlinks,
  // each before the hint and the refusal.
  const crashedId = `${folderId}-crashed`, sessionId = `${folderId}-session`;
  const [failed, setFailed] = useState<"restart" | "unlink" | undefined>(undefined);
  async function act(which: "restart" | "unlink", f: () => Promise<void>, words: (e: unknown) => string) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(which); setError(undefined); setFailed(undefined);
    try { await f(); focusAfter({ testid: "host-agent-bar" }); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(words(e)); setFailed(which); }
    finally { busyRef.current = false; setBusy(undefined); }
  }
  async function restart() { if (onRestart) await act("restart", onRestart, hostRestartErrorText); }
  async function unlink() { if (onUnlink) await act("unlink", onUnlink, hostUnlinkErrorText); }
  const crashed = !host.off && host.state === "crashed";
  const linked = host.tmuxSession !== undefined;
  const gone = linked && !host.off && host.state === "stopped";
  return (
    <div className={`host-agent-bar${crashed || gone ? " warn" : ""}${host.off ? " off" : ""}`} data-testid="host-agent-bar" role="group" aria-labelledby={folderId} tabIndex={-1}>
      <p><span data-testid="host-agent-folder" id={folderId}>{tr("host.runsIn", { folder: host.folder })}</span>{" "}
        {host.off ? <span data-testid="host-agent-off">{tr("host.off")}</span>
          : crashed ? <><span data-testid="host-agent-crashed" id={crashedId}>{tr("host.crashed")}</span>{onRestart ? <> <button type="button" className="link" data-testid="host-agent-restart" aria-describedby={error && failed === "restart" ? `${crashedId} ${errorId}` : crashedId} aria-disabled={busy !== undefined} onClick={() => void restart()}>{tr(busy === "restart" ? "host.restarting" : "host.restart")}</button></> : null}</>
          : null}
      </p>
      {linked ? (
        <p className="host-agent-link">
          <span data-testid="host-agent-session" id={sessionId}>{tr("host.linked", { session: host.tmuxSession! })}</span>
          {host.noHook ? <> <span data-testid="host-agent-nohook">{tr("host.noHook")}</span></> : null}
          {onUnlink ? <> <button type="button" className="link" data-testid="host-agent-unlink" title={tr("host.unlinkHint")} aria-describedby={error && failed === "unlink" ? `${sessionId} ${hintId} ${errorId}` : `${sessionId} ${hintId}`} aria-disabled={busy !== undefined} onClick={() => void unlink()}>{tr(busy === "unlink" ? "host.unlinking" : "host.unlink")}</button><span id={hintId} hidden>{tr("host.unlinkHint")}</span></> : null}
        </p>
      ) : null}
      {host.attention === "not_claude" ? <p className="notice warn" role="status" data-testid="host-agent-not-claude">{tr("host.attention.not_claude")}</p> : null}
      {host.attention === "folder_shared" ? <p className="notice warn" role="status" data-testid="host-agent-folder-shared">{tr("host.attention.folder_shared")}</p> : null}
      {gone ? <p className="notice warn" role="status" data-testid="host-agent-gone">{tr("host.linkLost")}</p> : null}
      {error ? <p className="error" role="alert" id={errorId} data-testid="host-agent-error">{error}</p> : null}
    </div>
  );
}
