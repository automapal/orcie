// D114 in the chat list and the chat: a host agent (Claude Code on the owner's Mac) is tagged "Mac", greyed out while host
// agents are off, and says when its session crashed (it died twice), with Restart through POST /api/agents/:id/restart.
import { useState } from "react";
import { ApiError, SignedOutError } from "./api";
import type { HostAgentView } from "./contract";

export const HOST_AGENT_TEXT = {
  tag: "Mac",
  runsIn: (folder: string) => `Runs on this Mac, as you, in ${folder}.`,
  off: "Host agents are off, so it takes no turns. An owner can turn them on under Settings → Safety.",
  crashed: "Its session stopped twice, so it waits for you.",
  stopped: "Its session starts with its next turn.",
} as const;

/** The row tag's words and hover text. */
export function hostTag(h: HostAgentView): { text: string; title: string; warn: boolean } {
  const text = h.off ? `${HOST_AGENT_TEXT.tag} · off` : h.state === "crashed" ? `${HOST_AGENT_TEXT.tag} · stopped` : HOST_AGENT_TEXT.tag;
  return { text, title: HOST_AGENT_TEXT.runsIn(h.folder), warn: !h.off && h.state === "crashed" };
}

export function hostRestartErrorText(e: unknown): string {
  if (e instanceof ApiError && e.code === "host_agents_off") return HOST_AGENT_TEXT.off;
  return "Could not restart. Try again.";
}

/** Under an owner's chat with a host agent: where it runs, and off or crashed with Restart. */
export function HostAgentBar({ host, onRestart, onSignedOut }: { host: HostAgentView; onRestart?: (() => Promise<void>) | undefined; onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  async function restart() {
    if (!onRestart) return;
    setBusy(true); setError(undefined);
    try { await onRestart(); } catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(hostRestartErrorText(e)); } finally { setBusy(false); }
  }
  const crashed = !host.off && host.state === "crashed";
  return (
    <div className={`host-agent-bar${crashed ? " warn" : ""}${host.off ? " off" : ""}`} data-testid="host-agent-bar">
      <p><span data-testid="host-agent-folder">{HOST_AGENT_TEXT.runsIn(host.folder)}</span>{" "}
        {host.off ? <span data-testid="host-agent-off">{HOST_AGENT_TEXT.off}</span>
          : crashed ? <><span data-testid="host-agent-crashed">{HOST_AGENT_TEXT.crashed}</span>{onRestart ? <> <button type="button" className="link" data-testid="host-agent-restart" disabled={busy} onClick={() => void restart()}>{busy ? "Restarting…" : "Restart"}</button></> : null}</>
          : null}
      </p>
      {error ? <p className="error" role="alert" data-testid="host-agent-error">{error}</p> : null}
    </div>
  );
}
