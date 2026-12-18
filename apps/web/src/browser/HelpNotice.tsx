// The browser help request (spec 07.1 B4, GAPS "Browser help request"): when an agent asks the owner to take over its browser
// (a sign-in, a CAPTCHA, a code), the owner sees it from any conversation, with the agent's reason as plain text and one button
// that opens that agent's browser view. The reason is untrusted text from the agent: it is shown as text, never as HTML or a link.
import { Icon } from "../Icons";
import { useT } from "../i18n";

export interface HelpAsk { readonly id: string; readonly name: string; readonly reason?: string | undefined }

export function BrowserHelpNotice({ asks, onOpen }: { asks: readonly HelpAsk[]; onOpen: (agentId: string) => void }) {
  const tr = useT();
  if (asks.length === 0) return null;
  return (
    <div className="help-asks" data-testid="browser-help-notice" role="alert">
      {asks.map((a) => (
        <p key={a.id} className="notice help-ask" data-testid={`browser-help-ask-${a.id}`}>
          <Icon name="browser" />
          <span className="help-ask-text">
            <strong>{tr("browser.noticeAsk", { name: a.name })}</strong>
            {a.reason ? <span className="help-ask-reason" data-testid="browser-help-ask-reason">{a.reason}</span>
              : <span className="help-ask-reason admin-sub" data-testid="browser-help-ask-hidden">{tr("browser.noReason")}</span>}
          </span>
          <button type="button" className="gs-action primary" data-testid={`browser-help-open-${a.id}`} onClick={() => onOpen(a.id)}
            aria-label={tr("browser.noticeOpenLabel", { name: a.name })}>{tr("browser.noticeOpen")}</button>
        </p>
      ))}
    </div>
  );
}
