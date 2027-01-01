import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { ApiError } from "./api";
import { FILE_LIMITS, type UploadedFile } from "./contract";
import { displayFileName } from "./fileName";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { insertMention, matchMentionables, mentionQuery, type Mentionable, type MentionQuery } from "./mentions";

/** The server's longest message, in characters (spec 01). */
export const MESSAGE_LIMIT = 8000;
/** Show the characters left once fewer than this remain. */
const SHOW_LEFT_BELOW = 500;
/** Board #232 [automapal-orcie-fe-4]: the counts left at which the count is said (and once it goes over), not on every key. */
const SAY_LEFT_AT = [100, 50, 10, 0] as const;
function leftMark(left: number): string {
  if (left >= SHOW_LEFT_BELOW) return "";
  if (left < 0) return "over";
  return String(SAY_LEFT_AT.filter((m) => left <= m).pop() ?? SHOW_LEFT_BELOW);
}

/** Unsent text per conversation, kept for as long as the page is open. */
const drafts = new Map<string, string>();
export function clearDrafts(): void { drafts.clear(); }

function touchFirst(): boolean {
  try { return window.matchMedia?.("(pointer: coarse)").matches === true; } catch { return false; }
}

/**
 * Where a message is written (spec 08 section 1.1). Desktop: Enter sends, Shift+Enter is a new line. Phone: Enter is a
 * new line and the button sends. Typing @ offers the conversation's members.
 */
export function MessageBox({ onSend, disabled = false, testIdPrefix = "composer", composerId, placeholder, mentionables = [], prefill, draftKey, onUpload, describedBy }: {
  onSend: (text: string, attachmentIds?: readonly string[]) => void; disabled?: boolean; testIdPrefix?: string; placeholder?: string;
  /** DOM id for the textarea, when the page's skip link points at it (the main composer). */
  composerId?: string;
  mentionables?: readonly Mentionable[];
  /** Put this text in the box, focused, caret at the end. A new `nonce` applies it again. */
  prefill?: { readonly text: string; readonly nonce: number } | undefined;
  /** Keeps a separate draft per key (a conversation, or a thread). */
  draftKey?: string | undefined;
  /** U10: uploads one file and answers what the server stored. Absent: no Attach button. */
  onUpload?: ((file: File) => Promise<UploadedFile>) | undefined;
  /** #484 [automapal-orcie-fe-3]: the id of a note about this box (the mirror's "text only" line), read with the box. */
  describedBy?: string | undefined;
}) {
  const tr = useT();
  const hint = placeholder ?? tr("composer.placeholder");
  const [files, setFiles] = useState<readonly Chip[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // Drag and drop: true while files are dragged over the box. leftOut: files past the per-message limit, said, not dropped silently.
  const [dropping, setDropping] = useState(false);
  const [leftOut, setLeftOut] = useState(0);
  const [text, setText] = useState(() => (draftKey ? drafts.get(draftKey) ?? "" : ""));
  const [mention, setMention] = useState<MentionQuery | undefined>(undefined);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  // Room chat a11y [automapal-orcie-fe]: sending with the Send button disabled it (the box is empty again), so focus fell to
  // <body> and the next message was many Tabs away. After a send, focus that fell off a control comes back to the box.
  // The check repeats every 50 ms for up to a second (a timer, since frames can be starved in a busy page): the browser may
  // move focus off the disabled button only at its next render, and the box may re-render in between. It stops once focus is on the box or on any other live control.
  const refocus = useRef(false);
  const refocusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(refocusTimer.current), []);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const until = Date.now() + 1000;
    const check = () => {
      const now = document.activeElement;
      if (now === box.current) return;
      const onSend = now?.getAttribute("data-testid") === `${testIdPrefix}-send`;
      const lost = !now || now === document.body || !now.isConnected || now.matches(":disabled");
      if (lost && box.current && !box.current.disabled) { box.current.focus(); return; }
      if ((lost || onSend) && Date.now() < until) refocusTimer.current = setTimeout(check, 50);
    };
    clearTimeout(refocusTimer.current);
    check();
  });
  const caretTo = useRef<number | undefined>(undefined);
  const selectTo = useRef<[number, number] | undefined>(undefined);
  const keyRef = useRef(draftKey);
  // Board #232 [automapal-orcie-fe-4]: removing a chip takes its button away, and the Attach button disables itself once the
  // message is full, so focus would fall to the page. A removed chip hands focus to the next chip's Remove (else the one
  // before, else the text box); a full Attach and a sent message hand it to the text box.
  const chips = useRef<HTMLUListElement>(null);
  const attach = useRef<HTMLButtonElement>(null);
  const refocusChip = useRef<number | undefined>(undefined);
  // The chip's own text changes from "Uploading…" to its size or error, which a screen reader doesn't hear; this says it.
  const [heard, setHeard] = useState("");
  useEffect(() => {
    const i = refocusChip.current;
    if (i === undefined) return;
    refocusChip.current = undefined;
    const rest = chips.current?.querySelectorAll<HTMLButtonElement>('[data-testid="file-chip-remove"]') ?? [];
    (rest[Math.min(i, rest.length - 1)] ?? box.current)?.focus();
  }, [files]);

  // Switching conversations: park this draft, bring back the other one.
  useEffect(() => {
    if (keyRef.current === draftKey) return;
    keyRef.current = draftKey;
    setText(draftKey ? drafts.get(draftKey) ?? "" : "");
    setMention(undefined);
  }, [draftKey]);
  useEffect(() => { if (keyRef.current) { if (text) drafts.set(keyRef.current, text); else drafts.delete(keyRef.current); } }, [text]);

  useEffect(() => {
    if (!prefill) return;
    caretTo.current = prefill.text.length;
    setText(prefill.text);
    setMention(undefined);
    box.current?.focus();
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Grow with the text up to the height the stylesheet allows; put the caret back after an insert.
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (caretTo.current !== undefined) { el.setSelectionRange(caretTo.current, caretTo.current); caretTo.current = undefined; }
    if (selectTo.current) { el.setSelectionRange(selectTo.current[0], selectTo.current[1]); selectTo.current = undefined; }
  }, [text]);

  const options = mention && mentionables.length > 0 ? matchMentionables(mentionables, mention.query) : [];
  const listOpen = options.length > 0;
  const left = MESSAGE_LIMIT - text.length;
  const uploading = files.some((f) => f.state === "uploading");
  const ready = files.filter((f) => f.state === "done" && f.stored).map((f) => f.stored!);
  const canSend = !disabled && !uploading && (text.trim().length > 0 || ready.length > 0) && left >= 0;
  // Board #232 [automapal-orcie-fe-4]: the shown count was a live "499", "498"… on every key, with no words. Now a polite
  // status, always in the page, says it in words when the count first shows and as it passes 100, 50, 10, 0 and over.
  const mark = leftMark(left);
  const [leftSaid, setLeftSaid] = useState("");
  useEffect(() => {
    setLeftSaid(mark === "" ? "" : mark === "over" ? tr("composer.over", { count: -left }) : tr("composer.left", { count: left }));
  }, [mark]); // eslint-disable-line react-hooks/exhaustive-deps

  // A different conversation starts with no files on the way.
  useEffect(() => { setFiles([]); setLeftOut(0); setHeard(""); }, [draftKey]);

  async function addFiles(list: FileList | readonly File[] | null) {
    if (!list || !onUpload || disabled) return;
    const room = FILE_LIMITS.attachmentsPerMessage - files.length;
    const all = Array.from(list);
    const picked = all.slice(0, Math.max(0, room));
    setLeftOut(all.length - picked.length);
    if (picked.length >= room && document.activeElement === attach.current) box.current?.focus();
    for (const file of picked) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      if (file.size > FILE_LIMITS.maxBytes) {
        setFiles((f) => [...f, { key, name: file.name, size: file.size, state: "failed", error: t("upload.tooLarge") }]);
        setHeard(t("composer.attachFailed", { name: displayFileName(file.name), error: t("upload.tooLarge") }));
        continue;
      }
      setFiles((f) => [...f, { key, name: file.name, size: file.size, state: "uploading" }]);
      try {
        const stored = await onUpload(file);
        setFiles((f) => f.map((c) => (c.key === key ? { ...c, state: "done", stored } : c)));
        setHeard(t("composer.attached", { name: displayFileName(file.name) }));
      } catch (e) {
        const error = uploadErrorText(e);
        setFiles((f) => f.map((c) => (c.key === key ? { ...c, state: "failed", error } : c)));
        setHeard(t("composer.attachFailed", { name: displayFileName(file.name), error }));
      }
    }
    if (picker.current) picker.current.value = "";
  }

  function track(value: string, caret: number) { setMention(mentionQuery(value, caret)); setPick(0); }
  function choose(o: Mentionable) {
    if (!mention) return;
    const next = insertMention(text, mention, o.insert ?? o.name);
    caretTo.current = next.caret;
    setText(next.text);
    setMention(undefined);
  }
  /** Bold and Code (U5): wrap the selection in the marker, or put an empty pair at the caret. */
  function wrap(marker: string) {
    const el = box.current; if (!el || disabled) return;
    const s = el.selectionStart ?? text.length, e = el.selectionEnd ?? s;
    const next = text.slice(0, s) + marker + text.slice(s, e) + marker + text.slice(e);
    if (next.length > MESSAGE_LIMIT) return;
    selectTo.current = [s + marker.length, e + marker.length];
    setText(next);
    el.focus();
  }
  /** The @ button (U5): type an @ at the caret and open the member list. */
  function startMention() {
    const el = box.current; if (!el || disabled) return;
    const s = el.selectionStart ?? text.length, e = el.selectionEnd ?? s;
    const before = text.slice(0, s);
    const at = (before === "" || /\s$/.test(before) ? "" : " ") + "@";
    const next = before + at + text.slice(e);
    if (next.length > MESSAGE_LIMIT) return;
    caretTo.current = s + at.length;
    setText(next);
    track(next, s + at.length);
    el.focus();
  }
  function submit() {
    if (!canSend) return;
    const names = ready.map((f) => f.name).join(", ");
    const body = text.trim() || (names.length <= 80 ? names : tr("composer.sentFiles", { count: ready.length }));
    if (ready.length > 0) onSend(body, ready.map((f) => f.id)); else onSend(body);
    // Focus in the bar (Send, a file chip) moves to the box now; otherwise the retry above catches focus that falls off later. One focus per send.
    if (document.activeElement?.closest(".mbox-bar")) box.current?.focus(); else refocus.current = true;
    setFiles([]); setLeftOut(0);
    setText("");
    setMention(undefined);
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (listOpen) {
      if (e.key === "ArrowDown") { e.preventDefault(); setPick((i) => (i + 1) % options.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i + options.length - 1) % options.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(options[pick] ?? options[0]!); return; }
      if (e.key === "Escape") { e.preventDefault(); setMention(undefined); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touchFirst()) { e.preventDefault(); submit(); }
  }

  const listId = `${testIdPrefix}-mention-options`;
  // #453 [automapal-orcie-fe-4]: typing "@" opened a list a screen reader never heard of (only the arrows said an option), and
  // no match said nothing at all. A polite status says how many members match and how to pick one, or that no one does.
  const asking = mention !== undefined && mentionables.length > 0;
  const matchSaid = !asking ? "" : listOpen ? tr("composer.matches", { count: options.length }) : tr("composer.noMatch");
  // How to send was shown only as a hidden picture of keys; the text box is described by it in words (Enter sends on a desktop).
  const keysId = `${testIdPrefix}-keys`;
  const sendsOnEnter = !touchFirst();
  return (
    <form className={`mbox${dropping ? " dropping" : ""}`} onSubmit={(e) => { e.preventDefault(); submit(); }}
      {...(onUpload && !disabled ? {
        onDragOver: (e: DragEvent) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDropping(true); } },
        onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); },
        onDrop: (e: DragEvent) => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); setDropping(false); void addFiles(e.dataTransfer.files); } },
      } : {})}>
      {dropping ? <div className="mbox-drop" data-testid={`${testIdPrefix}-drop`} aria-hidden="true">{tr("composer.drop", { count: FILE_LIMITS.attachmentsPerMessage })}</div> : null}
      {listOpen ? (
        <ul className="mbox-mentions mention-list" id={listId} role="listbox" data-testid="mention-list" aria-label={tr("composer.members")}>
          {options.map((o, i) => (
            <li key={o.id} id={`${listId}-${i}`} role="option" aria-selected={i === pick} data-testid="mention-option" className={i === pick ? "picked" : undefined}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}>
              <Avatar name={o.name} size="sm" /><span className="mention-name">{o.name}</span>{o.role ? <span className="mention-role">{o.role}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {/* aria-expanded is not allowed on a textarea (axe aria-allowed-attr); aria-autocomplete + aria-controls name the listbox while it is open. */}
      <textarea ref={box} id={composerId} data-testid={`${testIdPrefix}-input`} className="mbox-input" rows={1} value={text} placeholder={hint}
        maxLength={MESSAGE_LIMIT} disabled={disabled} aria-label={hint}
        {...(sendsOnEnter || describedBy ? { "aria-describedby": [describedBy, sendsOnEnter ? keysId : undefined].filter(Boolean).join(" ") } : {})} {...(left < 0 ? { "aria-invalid": true } : {})}
        // Board #232 [automapal-orcie-fe-4]: the arrows moved aria-selected only, so a screen reader heard nothing; the picked option is the active descendant.
        aria-autocomplete="list" {...(listOpen ? { "aria-controls": listId, "aria-activedescendant": `${listId}-${Math.min(pick, options.length - 1)}` } : {})}
        onChange={(e) => { setText(e.target.value); track(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onSelect={(e) => { const t = e.currentTarget; track(t.value, t.selectionStart ?? t.value.length); }}
        onKeyDown={onKey}
        onPaste={(e) => { if (onUpload && e.clipboardData.files.length > 0) { e.preventDefault(); void addFiles(e.clipboardData.files); } }} />
      {files.length > 0 ? (
        <ul ref={chips} className="mbox-files" data-testid={`${testIdPrefix}-files`} aria-label={tr("composer.files")}>
          {files.map((f, i) => (
            <li key={f.key} className={`mbox-chip ${f.state}`} data-testid="file-chip" data-state={f.state}>
              <span className="mbox-chip-name">{displayFileName(f.name)}</span>
              <span className="mbox-chip-meta" id={`${testIdPrefix}-chip-${f.key}`}>{f.state === "uploading" ? tr("composer.uploading") : f.state === "failed" ? f.error : sizeText(f.size)}</span>
              <button type="button" aria-label={tr("composer.remove", { name: displayFileName(f.name) })} data-testid="file-chip-remove"
                // #453 [automapal-orcie-fe-4]: a failed chip's Remove is described by why it failed, which the chip shows.
                {...(f.state === "failed" ? { "aria-describedby": `${testIdPrefix}-chip-${f.key}` } : {})}
                onClick={() => { refocusChip.current = i; setFiles((all) => all.filter((x) => x.key !== f.key)); }}>×</button>
            </li>
          ))}
        </ul>
      ) : null}
      <span className="sr-only" role="status" data-testid={`${testIdPrefix}-file-status`}>{heard}</span>
      {/* #453 [automapal-orcie-fe-4]: a status that arrives with its text is often not said; this one is always in the page. */}
      {leftOut > 0 ? <p className="mbox-note" aria-hidden="true" data-testid={`${testIdPrefix}-left-out`}>{tr("composer.leftOut", { count: leftOut, max: FILE_LIMITS.attachmentsPerMessage })}</p> : null}
      <span className="sr-only" role="status" data-testid={`${testIdPrefix}-left-out-status`}>{leftOut > 0 ? tr("composer.leftOut", { count: leftOut, max: FILE_LIMITS.attachmentsPerMessage }) : ""}</span>
      <span className="sr-only" role="status" data-testid={`${testIdPrefix}-mention-status`}>{matchSaid}</span>
      {sendsOnEnter ? <span id={keysId} hidden>{tr("composer.keys")}</span> : null}
      <div className="mbox-bar">
        <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-bold`} title={tr("composer.bold")} aria-label={tr("composer.bold")} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => wrap("**")}>
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z" /></svg>
        </button>
        <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-code`} title={tr("composer.code")} aria-label={tr("composer.code")} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => wrap("`")}>
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5" /></svg>
        </button>
        {onUpload ? (
          <>
            <button ref={attach} type="button" className="mbox-tool" data-testid={`${testIdPrefix}-attach`} title={tr("composer.attach.title")} aria-label={tr("composer.attach")} disabled={disabled || files.length >= FILE_LIMITS.attachmentsPerMessage} onClick={() => picker.current?.click()}>
              <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-9 9a1.8 1.8 0 0 1-2.6-2.6l8.3-8.3" /></svg>
            </button>
            <input ref={picker} type="file" multiple hidden data-testid={`${testIdPrefix}-file`} onChange={(e) => void addFiles(e.target.files)} />
          </>
        ) : null}
        {mentionables.length > 0 ? (
          <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-at`} title={tr("composer.mention")} aria-label={tr("composer.mention")} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={startMention}>
            <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5" /><path d="M15.5 12v1.5a2.5 2.5 0 005 0V12a8.5 8.5 0 10-3.4 6.8" /></svg>
          </button>
        ) : null}
        <span className="mbox-space" />
        {left < SHOW_LEFT_BELOW ? <span className={`mbox-left${left < 0 ? " over" : ""}`} data-testid={`${testIdPrefix}-left`} aria-hidden="true">{left}</span> : null}
        <span className="sr-only" role="status" data-testid={`${testIdPrefix}-left-status`}>{leftSaid}</span>
        <span className="mbox-hint" aria-hidden="true">{rich(tr("composer.hint"), { shift: <kbd>{"Shift"}</kbd>, enter: <kbd>{"Enter"}</kbd> })}</span>
        <button type="submit" className="mbox-send" data-testid={`${testIdPrefix}-send`} disabled={!canSend} aria-label={tr("composer.send")} title={tr("composer.send")}>
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7-7-1z" /></svg>
        </button>
      </div>
    </form>
  );
}

interface Chip { readonly key: string; readonly name: string; readonly size: number; readonly state: "uploading" | "done" | "failed"; readonly stored?: UploadedFile; readonly error?: string }

/** A drag that carries files (not text or a link from the page). */
function hasFiles(dt: DataTransfer | null): boolean { return !!dt && Array.from(dt.types).includes("Files"); }

export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function uploadErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 413) return t("upload.tooLarge");
    if (e.status === 409) return t("upload.archived");
    // 507 disk_quota (3b02f42): the instance's total store (FILE_LIMITS.instanceBytes) is full; not the per-file limit.
    if (e.status === 507) return t("upload.full");
    if (e.status === 429) return t("upload.rate");
    if (e.status === 501) return t("upload.unsupported");
  }
  return t("upload.failed");
}
