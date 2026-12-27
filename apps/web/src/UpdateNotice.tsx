// D121: the owner's update notice. The server checks the registry once a day (npm and brew installs only) and
// `GET /api/update` says whether a newer Orcie is out; nothing installs by itself, so the notice names the command.
// Owner only: the route answers 404 to anyone else, and then this shows nothing. Any failure also shows nothing.
import { useEffect, useState } from "react";
import { SignedOutError, type Api, type UpdateStatus } from "./api";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";

export const updateText = (latest: string) => t("settings.update.available", { version: latest });

export function UpdateNotice({ api, onSignedOut, testId = "update-notice" }: { api: Pick<Api, "updateStatus">; onSignedOut: () => void; testId?: string }) {
  const tr = useT();
  const [status, setStatus] = useState<UpdateStatus>({});
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.updateStatus()).then((s) => { if (live) setStatus(s); }, (err: unknown) => { if (live && err instanceof SignedOutError) onSignedOut(); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  // Board #232 [automapal-orcie-fe-4]: the status is there, empty, before the answer comes, so a screen reader says the notice
  // when it appears (one mounted with its text already in it is often not said). Nothing to dismiss: it goes once updated.
  return (
    <div role="status" data-testid={`${testId}-live`}>
      {status.latest ? <p className="admin-note update-notice" data-testid={testId}>
        {updateText(status.latest)} {rich(tr("settings.update.run"), { cmd: <code data-testid={`${testId}-command`}>{status.command}</code> })}
      </p> : null}
    </div>
  );
}
