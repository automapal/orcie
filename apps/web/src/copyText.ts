// Copy to the clipboard on any address. navigator.clipboard exists only in a secure context (https or localhost), so on the
// plain-http home-network address (D136) it is undefined and a bare call throws. Then a hidden textarea and the older copy
// command do it, which browsers still allow on http after a click. Rejects when neither works, so callers keep their own
// "couldn't copy" path. Text only: the value is set as a property, never parsed. Author: automapal-frontend-dev.
export async function copyText(text: string, doc: Document = document): Promise<void> {
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (clip && typeof clip.writeText === "function") {
    try { await clip.writeText(text); return; } catch { /* fall through to the older way */ }
  }
  // #167: the fallback selects a hidden textarea, which takes focus; give it back to the Copy button afterwards (on plain
  // http, such as the home-network address, this is the only path, and focus fell to <body>). [automapal-orcie-frontend]
  const was = doc.activeElement as HTMLElement | null;
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  doc.body.appendChild(area);
  try {
    area.select();
    const ok = typeof doc.execCommand === "function" && doc.execCommand("copy");
    if (!ok) throw new Error("copy refused");
  } finally {
    area.remove();
    if (was && was !== doc.body && was.isConnected && typeof was.focus === "function") was.focus({ preventScroll: true });
  }
}
