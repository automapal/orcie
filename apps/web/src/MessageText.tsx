import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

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

export function MessageText({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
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
        table: ({ children }) => <div className="post-table"><table>{children}</table></div>,
      }}
    >
      {text}
    </Markdown>
  );
}
