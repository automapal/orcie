import { useState, type ReactNode } from "react";
import { copyText } from "./copyText";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useContext } from "react";
import { MentionNames, remarkMentions } from "./MentionChips";
import { useT } from "./i18n";

// Raw HTML in message text is never rendered: react-markdown ignores it, so markup shows as text.
// Live links are limited to http(s), mailto, in-page anchors and same-origin paths. A path that
// starts with "//" or "/\" is a different host to a browser, so it is not accepted as relative.
// Browsers strip ASCII tab, LF and CR from a URL before parsing it, so "/<TAB>/host" would become
// "//host". Any control character in a target is therefore a reason to drop the link entirely.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function safeUrl(url: string): string {
  if (CONTROL_CHARS.test(url)) return "";
  const u = url.trim();
  if (/^(https?:|mailto:)/i.test(u)) return u;
  if (u.startsWith("#")) return u;
  if (u.startsWith("/") && !/^\/[/\\]/.test(u)) return u;
  return "";
}

// Plain text of a rendered node, for the Copy button.
function textOf(n: ReactNode): string {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  if (n && typeof n === "object" && "props" in n) return textOf((n as { props: { children?: ReactNode } }).props.children);
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const tr = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try { await copyText(textOf(children).replace(/\n$/, "")); setState("copied"); }
    catch { setState("failed"); }
    window.setTimeout(() => setState("idle"), 1500);
  }
  return (
    <div className="code-block">
      <button type="button" className="code-copy" data-testid="code-copy" onClick={() => void copy()} aria-label={tr("msgText.copyCode")}>
        {tr(state === "copied" ? "common.copied" : state === "failed" ? "msgText.copyFailed" : "common.copy")}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

export function MessageText({ text, mentionNames }: { text: string; mentionNames?: readonly string[] }) {
  const known = useContext(MentionNames), names = mentionNames ?? known;
  return (
    <Markdown
      remarkPlugins={[remarkGfm, [remarkMentions, { names }]]}
      urlTransform={safeUrl}
      components={{
        a: ({ href, children }) => (
          <a href={href || undefined} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        ),
        // Images would load third-party resources (blocked by img-src 'self', and a tracking route),
        // so an image is shown as its alt text only.
        img: ({ alt }) => <span>{alt}</span>,
        // A wide table scrolls inside its own box instead of stretching the page on a phone.
        pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
        table: ({ children }) => <div className="post-table"><table>{children}</table></div>,
      }}
    >
      {text}
    </Markdown>
  );
}
