import Markdown from "react-markdown";

// Raw HTML in message text is never rendered: react-markdown ignores it, so markup shows as text.
// Only http(s), mailto and relative links stay live; everything else loses its target.
function safeUrl(url: string): string {
  return /^(https?:|mailto:|\/|#)/i.test(url.trim()) ? url : "";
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
      }}
    >
      {text}
    </Markdown>
  );
}
