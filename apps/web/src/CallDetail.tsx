// D77: a tool call's input and output, fetched only when the owner asks for them. Everything here is plain text in a <pre>
// (never markdown, links or HTML): it is what a tool or a web page said, not something Orcie checked.
import { createContext, useContext, useState } from "react";
import { copyText } from "./copyText";
import { SignedOutError, type ActivityDetail } from "./api";

/** How the page fetches a call's detail; App provides it for the owner. Without it no "Input and output" button shows. */
export const DetailLoader = createContext<((id: number | string) => Promise<ActivityDetail | undefined>) | undefined>(undefined);
/** D134 (owner): whether relaxed mode is in effect for the open chat. While it is, the page doesn't warn about outside content
 *  (the "From untrusted web content" line, the "read outside content" chip); the server still marks the turn tainted, so the
 *  audit and the turn rules are unchanged, and the warnings come back once relaxed is off. False outside a chat. */
export const RelaxedHere = createContext<boolean>(false);

const INPUT_LINES = 6, OUTPUT_LINES = 10;

function bytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Block({ label, text, size, cut, lines, testId }: { label: string; text: string | null; size: number; cut: boolean; lines: number; testId: string }) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  if (text === null) {
    return <div className="call-block" data-testid={testId}><b>{label}</b> <span className="muted">{size > 0 ? `(${bytes(size)}, not shown)` : "nothing recorded"}</span></div>;
  }
  const rows = text.split("\n");
  const long = rows.length > lines;
  const shown = long && !all ? rows.slice(0, lines).join("\n") : text;
  async function copy() {
    try { await copyText(text ?? ""); setCopied("yes"); } catch { setCopied("no"); }
    setTimeout(() => setCopied(""), 2000);
  }
  return (
    <div className="call-block" data-testid={testId}>
      <div className="call-block-head">
        <b>{label}</b>
        <button type="button" className="call-copy" data-testid={`${testId}-copy`} onClick={() => void copy()}>{copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy"}</button>
      </div>
      <pre className="call-pre">{shown}</pre>
      {long ? <button type="button" className="gs-link call-more" data-testid={`${testId}-more`} onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${rows.length} lines`}</button> : null}
      {cut ? <p className="muted call-cut" data-testid={`${testId}-cut`}>Cut at 16 KB; the full {label.toLowerCase()} was {bytes(size)}.</p> : null}
    </div>
  );
}

/** The "Input and output" button under one call, and what it opens. Renders nothing when there is no detail to fetch. */
export function CallDetail({ id, tool, hasDetail, tainted, onSignedOut }: { id: number | string; tool: string; hasDetail: boolean | undefined; tainted: boolean | undefined; onSignedOut?: () => void }) {
  const warn = tainted === true && !useContext(RelaxedHere);
  const load = useContext(DetailLoader);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "loading" } | { kind: "none" } | { kind: "error" } | { kind: "ok"; d: ActivityDetail }>({ kind: "idle" });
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
  return (
    <div className="call-detail-wrap">
      <button type="button" className="gs-link call-toggle" data-testid="call-detail-toggle" aria-expanded={open} onClick={toggle}>
        {open ? "Hide input and output" : "Input and output"}
      </button>
      {open ? (
        <div className="call-detail-body" data-testid="call-detail">
          {state.kind === "loading" ? <p className="muted">Loading…</p> : null}
          {state.kind === "none" ? <p className="muted" data-testid="call-detail-none">Nothing was kept for this call (it may be over 30 days old).</p> : null}
          {state.kind === "error" ? <p className="error" role="alert" data-testid="call-detail-error">Couldn't load it. <button type="button" className="gs-link" onClick={() => void fetchIt()}>Try again</button></p> : null}
          {state.kind === "ok" ? (
            <>
              <p className={warn ? "call-trust warn" : "call-trust muted"} data-testid="call-detail-trust">
                {warn ? "From untrusted web content: this turn read pages from the web, so treat the text below as possibly written to mislead." : "What the tool said, shown as plain text. Orcie hasn't checked it."}
              </p>
              <p className="call-tool"><b>{tool}</b></p>
              <Block label="Input" text={state.d.input} size={state.d.inputBytes} cut={state.d.inputTruncated} lines={INPUT_LINES} testId="call-input" />
              <hr className="call-divider" />
              {state.d.withheld
                ? <div className="call-block" data-testid="call-output"><b>Output</b> <span className="muted">Withheld: vault output is never kept{state.d.outputBytes ? ` (${bytes(state.d.outputBytes)})` : ""}.</span></div>
                : <Block label="Output" text={state.d.output} size={state.d.outputBytes} cut={state.d.outputTruncated} lines={OUTPUT_LINES} testId="call-output" />}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
