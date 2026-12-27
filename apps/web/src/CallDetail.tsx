// D77: a tool call's input and output, fetched only when the owner asks for them. Everything here is plain text in a <pre>
// (never markdown, links or HTML): it is what a tool or a web page said, not something Orcie checked.
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { copyText } from "./copyText";
import { SignedOutError, type ActivityDetail } from "./api";
import { t, useT } from "./i18n";

/** How the page fetches a call's detail; App provides it for the owner. Without it no "Input and output" button shows. */
export const DetailLoader = createContext<((id: number | string) => Promise<ActivityDetail | undefined>) | undefined>(undefined);
/** D134 (owner): whether relaxed mode is in effect for the open chat. While it is, the page doesn't warn about outside content
 *  (the "From untrusted web content" line, the "read outside content" chip); the server still marks the turn tainted, so the
 *  audit and the turn rules are unchanged, and the warnings come back once relaxed is off. False outside a chat. */
export const RelaxedHere = createContext<boolean>(false);

const INPUT_LINES = 6, OUTPUT_LINES = 10;

/**
 * D150 (dsh's `formatToolBody`): a call's arguments are shown indented when they are a JSON object or array, so a command and
 * its description sit on their own lines; anything else is shown exactly as stored. Display only: the text stays plain text.
 */
export function prettyInput(text: string): string {
  const s = text.trim();
  if (!(s.startsWith("{") || s.startsWith("["))) return text;
  try {
    const v: unknown = JSON.parse(s);
    return v !== null && typeof v === "object" ? JSON.stringify(v, null, 2) : text;
  } catch { return text; }
}

function bytes(n: number): string {
  if (n < 1024) return t("call.bytes", { n });
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Block({ which, text, size, cut, lines, testId }: { which: "input" | "output"; text: string | null; size: number; cut: boolean; lines: number; testId: string }) {
  const tr = useT();
  const label = tr(which === "input" ? "call.input" : "call.output");
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const ids = useId();
  const labelId = `${ids}-label`, preId = `${ids}-pre`;
  const pre = useRef<HTMLPreElement>(null);
  // [automapal-orcie-frontend] #237: one timer for "Copied": a second copy restarts it (so the word doesn't vanish early), and
  // closing the detail stops it.
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  // #313 [automapal-orcie-fe-2]: a <pre> that scrolls (past its max height) takes a Tab stop, so a keyboard user can scroll it
  // (axe scrollable-region-focusable); one that fits doesn't add a stop.
  const [scrolls, setScrolls] = useState(false);
  const body = text === null ? "" : which === "input" ? prettyInput(text) : text;
  const rows = body.split("\n");
  const long = rows.length > lines;
  const shown = long && !all ? rows.slice(0, lines).join("\n") : body;
  useLayoutEffect(() => {
    const el = pre.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollHeight > el.clientHeight + 1);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [shown]);
  if (text === null) {
    return <div className="call-block" data-testid={testId}><b>{label}</b> <span className="muted">{size > 0 ? tr("call.notShown", { size: bytes(size) }) : tr("call.nothing")}</span></div>;
  }
  async function copy() {
    clearTimeout(copyTimer.current);
    // #237: clear first, so a second copy is announced again by the status.
    setCopied("");
    let ok = true;
    try { await copyText(body); } catch { ok = false; }
    setCopied(ok ? "yes" : "no");
    copyTimer.current = setTimeout(() => setCopied(""), 2000);
  }
  const copyWords = tr(copied === "yes" ? "common.copied" : copied === "no" ? "call.copyFailed" : "common.copy");
  return (
    <div className="call-block" data-testid={testId}>
      <div className="call-block-head">
        <b id={labelId}>{label}</b>
        {/* #313: "Copy" says which block it copies; a screen reader hears "Copied" / "Couldn't copy" from the status. */}
        <button type="button" className="call-copy" data-testid={`${testId}-copy`} aria-describedby={labelId} onClick={() => void copy()}>{copyWords}</button>
        <span className="sr-only" role="status" data-testid={`${testId}-copy-status`}>{copied ? copyWords : ""}</span>
      </div>
      {/* #237: a <pre> that takes a Tab stop is named by its block ("Input", "Output"), so focus on it doesn't land on nothing. */}
      <pre className="call-pre" id={preId} ref={pre} tabIndex={scrolls ? 0 : undefined} role={scrolls ? "group" : undefined} aria-labelledby={scrolls ? labelId : undefined} data-testid={`${testId}-pre`}>{shown}</pre>
      {long ? <button type="button" className="gs-link call-more" data-testid={`${testId}-more`} aria-expanded={all} aria-controls={preId} aria-describedby={labelId} onClick={() => setAll(!all)}>{all ? tr("call.less") : tr("call.all", { count: rows.length })}</button> : null}
      {cut ? <p className="muted call-cut" data-testid={`${testId}-cut`}>{tr(which === "input" ? "call.cut.input" : "call.cut.output", { size: bytes(size) })}</p> : null}
    </div>
  );
}

/** The "Input and output" button under one call, and what it opens. Renders nothing when there is no detail to fetch. */
export function CallDetail({ id, tool, hasDetail, tainted, onSignedOut, describedBy }: { id: number | string; tool: string; hasDetail: boolean | undefined; tainted: boolean | undefined; onSignedOut?: () => void; describedBy?: string }) {
  const tr = useT();
  const warn = tainted === true && !useContext(RelaxedHere);
  const load = useContext(DetailLoader);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "loading" } | { kind: "none" } | { kind: "error" } | { kind: "ok"; d: ActivityDetail }>({ kind: "idle" });
  const bodyId = useId();
  const errorId = `${bodyId}-error`;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  if (!load || !hasDetail) return null;
  async function fetchIt() {
    setState({ kind: "loading" });
    try {
      const d = await load!(id);
      setState(d ? { kind: "ok", d } : { kind: "none" });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut?.(); return; }
      setState({ kind: "error" });
    }
  }
  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (state.kind === "idle" || state.kind === "error")) void fetchIt();
  }
  // #313 [automapal-orcie-fe-2]: Esc anywhere in an open detail (or on its button) closes it and puts focus on the button. It
  // marks the key handled, so the list of calls around it (and a thread panel) doesn't also close.
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !open || e.defaultPrevented) return;
    e.preventDefault();
    setOpen(false);
    toggleRef.current?.focus();
  }
  // Try again unmounts itself; focus moves to the detail box (which then shows Loading, the result or the error) instead of
  // dropping to the page.
  function retry() {
    bodyRef.current?.focus();
    void fetchIt();
  }
  // #274 [automapal-orcie-frontend]: a failed load describes the button that opened it and Try again, so moving back onto
  // either says why the box is empty, not only the one-time alert.
  const failed = open && state.kind === "error";
  return (
    <div className="call-detail-wrap" onKeyDown={onKey}>
      <button type="button" ref={toggleRef} className="gs-link call-toggle" data-testid="call-detail-toggle" aria-expanded={open} aria-controls={open ? bodyId : undefined} aria-describedby={[describedBy, failed ? errorId : undefined].filter(Boolean).join(" ") || undefined} onClick={toggle}>
        {tr(open ? "call.hide" : "call.show")}
      </button>
      {/* [automapal-orcie-frontend] #237: one status that is there before the detail opens, so a screen reader hears Loading
          and then "Nothing was kept" (a status inserted with its text already in it often isn't read). */}
      <span className="sr-only" role="status" data-testid="call-detail-status">{!open ? "" : state.kind === "loading" ? tr("common.loading") : state.kind === "none" ? tr("call.none") : ""}</span>
      {open ? (
        // #237: Try again puts focus here, so the box has a role and a name ("Input and output").
        <div className="call-detail-body" id={bodyId} ref={bodyRef} tabIndex={-1} role="group" aria-label={tr("call.show")} data-testid="call-detail">
          {state.kind === "loading" ? <p className="muted" data-testid="call-detail-loading">{tr("common.loading")}</p> : null}
          {state.kind === "none" ? <p className="muted" data-testid="call-detail-none">{tr("call.none")}</p> : null}
          {state.kind === "error" ? <p className="error" role="alert" data-testid="call-detail-error"><span id={errorId}>{tr("call.loadError")}</span> <button type="button" className="gs-link" data-testid="call-detail-retry" aria-describedby={errorId} onClick={retry}>{tr("call.retry")}</button></p> : null}
          {state.kind === "ok" ? (
            <>
              <p className={warn ? "call-trust warn" : "call-trust muted"} data-testid="call-detail-trust">
                {tr(warn ? "call.untrusted" : "call.plain")}
              </p>
              {/* #274: the tool's name (Bash, WebFetch, an MCP tool) is an identifier, read as English in a Chinese page. */}
              <p className="call-tool"><b lang="en" data-testid="call-detail-tool">{tool}</b></p>
              <Block which="input" text={state.d.input} size={state.d.inputBytes} cut={state.d.inputTruncated} lines={INPUT_LINES} testId="call-input" />
              <hr className="call-divider" />
              {state.d.withheld
                ? <div className="call-block" data-testid="call-output"><b>{tr("call.output")}</b> <span className="muted">{state.d.outputBytes ? tr("call.withheldSize", { size: bytes(state.d.outputBytes) }) : tr("call.withheld")}</span></div>
                : <Block which="output" text={state.d.output} size={state.d.outputBytes} cut={state.d.outputTruncated} lines={OUTPUT_LINES} testId="call-output" />}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
