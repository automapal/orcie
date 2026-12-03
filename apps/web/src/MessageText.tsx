import Markdown from "react-markdown";

// Raw HTML in message text is never rendered: react-markdown ignores it, so markup shows as text.
// Live links are limited to http(s), mailto, in-page anchors and same-origin paths. A path that
// starts with "//" or "/\" is a different host to a browser, so it is not accepted as relative.
function safeUrl(url: string): string {
  const u = url.trim();
  if (/^(https?:|mailto:)/i.test(u)) return u;
  if (u.startsWith("#")) return u;
  if (u.startsWith("/") && !/^\/[/\\]/.test(u)) return u;
  return "";
}

export function MessageText({ text }: { text: string }) {
  return (
    <Markdown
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
      }}
    >
      {text}
    </Markdown>
  );
}
