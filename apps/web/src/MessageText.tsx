import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { copyText } from "./copyText";
import Markdown, { type Components } from "react-markdown";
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

// True while the element is wider than its box, so it scrolls sideways. Such a box is a tab stop and a named region, so a
// keyboard user can reach and scroll it (axe scrollable-region-focusable); one that fits adds no tab stop. It measures again
// when the box resizes and whenever `content` changes, since text growing in place (a streaming reply) can overflow a box
// that keeps its size. [automapal-orcie-fe-4]
export function useScrolls<T extends HTMLElement>(content: string): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setScrolls(el.scrollWidth > el.clientWidth + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (el) setScrolls(el.scrollWidth > el.clientWidth + 1);
  }, [content]);
  return [ref, scrolls];
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const tr = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  const [pre, scrolls] = useScrolls<HTMLPreElement>(textOf(children));
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    window.clearTimeout(timer.current);
    try { await copyText(textOf(children).replace(/\n$/, "")); setState("copied"); }
    catch { setState("failed"); }
    timer.current = window.setTimeout(() => setState("idle"), 1500);
  }
  const said = state === "copied" ? tr("common.copied") : state === "failed" ? tr("msgText.copyFailed") : "";
  // The button's name stays "Copy code"; the result is said once through an always-mounted status beside it (not inside
  // the button), and focus stays on the button.
  return (
    <div className="code-block" data-testid="code-block">
      <button type="button" className="code-copy" data-testid="code-copy" onClick={() => void copy()} aria-label={tr("msgText.copyCode")}>
        <span aria-hidden="true">{said || tr("common.copy")}</span>
      </button>
      <span role="status" className="sr-only" data-testid="code-copy-live">{said}</span>
      <pre ref={pre} {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": tr("msgText.codeScrolls") } : {})}>{children}</pre>
    </div>
  );
}

function PostTable({ children }: { children?: ReactNode }) {
  const tr = useT();
  const [box, scrolls] = useScrolls<HTMLDivElement>(textOf(children));
  return (
    <div ref={box} className="post-table" data-testid="post-table" {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": tr("msgText.tableScrolls") } : {})}>
      <table>{children}</table>
    </div>
  );
}

// #250 [automapal-orcie-fe]: code, commands and bare links are English text whatever the page language is, so a zh-CN screen
// reader reads `npm run ci` in an English voice instead of spelling it in Chinese. Text with a letter outside Latin (a comment
// in Chinese, say) is left in the page language.
const LATIN_ONLY = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u;
const enIf = (text: string) => (text.trim() && LATIN_ONLY.test(text) ? { lang: "en" } : {});
/** The words of a link that are its own address (an autolink, or `[https://x](https://x)`), less a mailto: prefix. */
const isOwnUrl = (text: string, href: string) => text.trim() !== "" && [href, href.replace(/^mailto:/i, "")].includes(text.trim());

// Module-level so the element types stay the same across renders: a map rebuilt on each render remounts every code block
// and table whenever the list re-renders, which drops keyboard focus from a scroll region or Copy. [automapal-orcie-fe-4]
const COMPONENTS: Components = {
  // A link with no words (`[](https://x)`) shows its address, so it has a name. [automapal-orcie-fe]
  a: ({ href, children }) => {
    const words = textOf(children);
    const shown = href && !words.trim() ? href : undefined;
    return (
      <a href={href || undefined} target="_blank" rel="noopener noreferrer" {...(href && (shown || isOwnUrl(words, href)) ? { lang: "en" } : {})}>
        {shown ?? children}
      </a>
    );
  },
  code: ({ className, children }) => <code className={className} {...enIf(textOf(children))}>{children}</code>,
  // Images would load third-party resources (blocked by img-src 'self', and a tracking route),
  // so an image is shown as its alt text only.
  img: ({ alt }) => <span>{alt}</span>,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // A wide table scrolls inside its own box instead of stretching the page on a phone.
  table: ({ children }) => <PostTable>{children}</PostTable>,
};

export function MessageText({ text, mentionNames }: { text: string; mentionNames?: readonly string[] }) {
  const known = useContext(MentionNames), names = mentionNames ?? known;
  return (
    <Markdown
      remarkPlugins={[remarkGfm, [remarkMentions, { names }]]}
      urlTransform={safeUrl}
      components={COMPONENTS}
    >
      {text}
    </Markdown>
  );
}
