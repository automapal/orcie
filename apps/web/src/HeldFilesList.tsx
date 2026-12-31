// #1794 slice 5b [automapal-orcie-fe-3] (docs/design/d1794-channel-files.md §4.3, §7, §10 item 5): one binding's files held for the
// owner, oldest first: name, size, type in words, who sent it (plain text) and how long it has waited. Let in and Delete each ask
// once and name the file to a screen reader; a busy row keeps focus and takes one press; on success the row goes, a status says
// so and focus moves to the heading. Placed by fe-2 in the binding view's held slot (slice 5a).
import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { ApiError } from "./api";
import type { ChannelHeldFile } from "./contract";
import { cutText } from "./channelBindings";
import { FileTypeChip } from "./FileTypeChip";
import { heldAgeText } from "./heldFiles";
import { t, useT } from "./i18n";
import { sizeText } from "./MessageBox";
import { lanPowerText, lanRefusalText, tryAgainText } from "./notEncrypted";
import { useBusy } from "./busy";

export type HeldFilesApi = Pick<Api, "heldFiles" | "letInHeldFile" | "deleteHeldFile">;
type Action = "let_in" | "delete";

const errorText = (e: unknown) => lanPowerText(e) ?? lanRefusalText(e) ?? (e instanceof Error && e.message ? e.message : tryAgainText(e));
/** 409 not_held or 404: someone else (or the 7-day timer) got there first, so the list is read again. */
const gone = (e: unknown) => e instanceof ApiError && (e.status === 404 || (e.status === 409 && e.code === "not_held"));

export function HeldFilesList({ api, bindingId, now }: { api: HeldFilesApi; bindingId: string; now?: number | undefined }) {
  const tr = useT();
  const [files, setFiles] = useState<readonly ChannelHeldFile[] | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<{ id: string; action: Action } | undefined>(undefined);
  const [rowError, setRowError] = useState<{ id: string; text: string } | undefined>(undefined);
  const [status, setStatus] = useState("");
  const { start, end, isBusy } = useBusy();
  const title = useRef<HTMLHeadingElement>(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const load = useCallback(() => {
    setLoadError(undefined);
    api.heldFiles(bindingId).then((f) => { if (live.current) setFiles(f); })
      .catch((e: unknown) => { if (live.current) { setFiles(undefined); setLoadError(errorText(e)); } });
  }, [api, bindingId]);
  useEffect(() => { setFiles(undefined); load(); }, [load]);

  const act = (f: ChannelHeldFile, action: Action) => {
    if (isBusy()) return;
    if (!window.confirm(t(action === "let_in" ? "files.held.confirmLetIn" : "files.held.confirmDelete", { name: f.name }))) return;
    if (!start()) return;
    setBusy({ id: f.id, action }); setRowError(undefined); setStatus("");
    const call = action === "let_in" ? api.letInHeldFile(bindingId, f.id) : api.deleteHeldFile(bindingId, f.id);
    call.then(() => {
      if (!live.current) return;
      setFiles((l) => l?.filter((x) => x.id !== f.id));
      setStatus(t(action === "let_in" ? "files.held.letInDone" : "files.held.deleted", { name: f.name }));
      title.current?.focus();
    }).catch((e: unknown) => {
      if (!live.current) return;
      if (gone(e)) { load(); return; }
      setRowError({ id: f.id, text: errorText(e) });
    }).finally(() => { end(); if (live.current) setBusy(undefined); });
  };

  const at = now ?? Date.now();
  const label = (col: "size" | "type" | "sender" | "age") =>
    <span className="held-file-label" aria-hidden="true" data-testid="held-file-label">{tr(`files.held.col.${col}`)}</span>;
  return (
    <section className="held-files" data-testid="held-files" role="region" aria-labelledby={`held-files-title-${bindingId}`}>
      <h3 id={`held-files-title-${bindingId}`} ref={title} tabIndex={-1} data-testid="held-files-title">{tr("files.held.title")}</h3>
      {loadError !== undefined ? (
        <p className="error" role="alert" data-testid="held-files-error">{tr("files.held.loadFailed", { why: loadError })}{" "}
          <button type="button" data-testid="held-files-retry" onClick={load}>{tr("common.retry")}</button></p>
      ) : files === undefined ? (
        <p data-testid="held-files-loading">{tr("files.held.loading")}</p>
      ) : files.length === 0 ? (
        <p data-testid="held-files-none">{tr("files.held.none")}</p>
      ) : (
        // #617 [automapal-orcie-fe-3]: in a narrow form (a phone, or the 560 px binding form) the rows stack as cards, so Let in and
        // Delete are never pushed off the edge. CSS display changes can drop table semantics, so the roles are set in markup; the
        // visible label in each stacked cell is aria-hidden, since the column header already names the cell to a screen reader.
        <table className="held-files-table" role="table">
          <thead role="rowgroup"><tr role="row">
            <th scope="col" role="columnheader">{tr("files.held.col.name")}</th><th scope="col" role="columnheader">{tr("files.held.col.size")}</th>
            <th scope="col" role="columnheader">{tr("files.held.col.type")}</th><th scope="col" role="columnheader">{tr("files.held.col.sender")}</th>
            <th scope="col" role="columnheader">{tr("files.held.col.age")}</th>
            <th scope="col" role="columnheader"><span className="sr-only">{tr("files.held.col.actions")}</span></th>
          </tr></thead>
          <tbody role="rowgroup">
            {files.map((f) => {
              const name = cutText(f.name, 120);
              const rowBusy = busy !== undefined;
              const err = rowError?.id === f.id ? rowError.text : undefined;
              return (
                <tr key={f.id} role="row" data-testid="held-file" data-id={f.id}>
                  <th scope="row" role="rowheader" className="held-file-name" data-testid="held-file-name">{name}</th>
                  <td role="cell">{label("size")}{sizeText(f.size)}</td>
                  <td role="cell">{label("type")}<FileTypeChip type={f.contentType} /></td>
                  <td role="cell" data-testid="held-file-sender">{label("sender")}{cutText(f.senderLabel, 64)}</td>
                  <td role="cell" data-testid="held-file-age">{label("age")}<time dateTime={f.heldAt}>{heldAgeText(f.heldAt, at)}</time></td>
                  <td role="cell" className="held-file-actions">
                    <button type="button" data-testid="held-file-let-in" aria-disabled={rowBusy} aria-label={tr("files.held.letInName", { name })}
                      onClick={() => act(f, "let_in")}>{busy?.id === f.id && busy.action === "let_in" ? tr("files.held.lettingIn") : tr("files.held.letIn")}</button>{" "}
                    <button type="button" data-testid="held-file-delete" aria-disabled={rowBusy} aria-label={tr("files.held.deleteName", { name })}
                      onClick={() => act(f, "delete")}>{busy?.id === f.id && busy.action === "delete" ? tr("delivery.deleting") : tr("common.delete")}</button>
                    {err ? <span className="error" role="alert" data-testid="held-file-error">{err}</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <span className="sr-only" role="status" data-testid="held-files-status">{status}</span>
    </section>
  );
}
