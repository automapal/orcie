// #1324 [automapal-orcie-fe-2]: D125, what a member who manages an agent reads of its self-edits. History, held proposals
// (Reject only) and runbooks (read only); approve, revert and runbook writes stay the owner's. A member who cannot post sees it
// all read-only, as does one whose Reject the server refused with 403 cannot_send. #1329: daily limits and autonomy, lower only. Every word comes from the catalogs.
import type { ReactNode } from "react";
import type { Api } from "./api";
import { useT } from "./i18n";
import { ProfileHistory } from "./ProfileHistory";
import { RunbooksPanel } from "./RunbooksPanel";
import { ManagedAgentLimits } from "./ManagedAgentLimits";
import { ManagedAgentWork } from "./ManagedAgentWork";
import { useFocusOnOpen } from "./focusOnOpen";
import { useReturnFocus } from "./modalFocus";

export function ManagedAgentProfile({ api, agentId, name, canSend, access, onSignedOut, onClose }: {
  api: Api; agentId: string; name: string;
  /** The member's send right (D88a); false shows the page read-only from the start. */
  canSend?: boolean | undefined;
  /** #1672 slice 5 [automapal-orcie-fe-2]: "who can do what here", read-only (held with agent.configure). */
  access?: ReactNode;
  onSignedOut: () => void; onClose: () => void;
}) {
  const tr = useT();
  const title = useFocusOnOpen();
  useReturnFocus({ fallback: () => document.querySelector<HTMLElement>('[data-testid="managed-profile"]') });
  return (
    <section className="create-form profile-form" data-testid="managed-agent-profile" data-agent={agentId} aria-label={tr("profile.formLabel", { name })}>
      <h1 ref={title} tabIndex={-1}><button type="button" className="back" data-testid="back" onClick={onClose} aria-label={tr("profile.back")}>‹</button>{tr("profile.title", { name })}</h1>
      <p className="hint" data-testid="managed-agent-lead">{tr("managed.profile.lead", { name })}</p>
      <ProfileHistory api={api} agentId={agentId} manager readOnly={canSend === false} onSignedOut={onSignedOut} />
      <RunbooksPanel api={api} agentId={agentId} name={name} readOnly onSignedOut={onSignedOut} />
      {/* #1329: daily limits and autonomy, lower only; pause and resume stay the owner's. */}
      <ManagedAgentLimits api={api} agentId={agentId} name={name} readOnly={canSend === false} onSignedOut={onSignedOut} />
      {/* #1317 [automapal-orcie-frontend]: its tasks (Cancel only), plans, tool calls and usage, read-only otherwise. */}
      <ManagedAgentWork api={api} agentId={agentId} name={name} readOnly={canSend === false} onSignedOut={onSignedOut} />
      {access}
      {/* The heading's ‹ is shown on narrow screens only; this button is how a wide screen leaves the page. */}
      <div className="actions">
        <button type="button" data-testid="managed-profile-close" onClick={onClose}>{tr("managed.profile.close")}</button>
      </div>
    </section>
  );
}
