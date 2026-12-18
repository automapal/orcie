/**
 * The cloud pages' look (owner, 2026-12-18: "the sign-in page needs to be fixed"): the web app's colour tokens, the Orcie
 * mark and name at the top, the page in a centred card, full-width buttons, dark mode, and a phone layout. Everything is
 * inline (the pages' CSP allows inline styles only, no external sheets, fonts or images); the two marks are inline SVG.
 */

/** The web app's tokens (apps/web/src/styles.css :root), light and dark. */
export const PAGE_STYLE = [
  ":root{color-scheme:light dark;--bg:#f4f5f7;--card:#fff;--fg:#1a1a1a;--muted:#666;--line:#ddd;--accent:#2557d6;--on-accent:#fff;--bad:#b42318}",
  "@media (prefers-color-scheme:dark){:root{--bg:#15161a;--card:#1d1e23;--fg:#e8e8ea;--muted:#9a9aa3;--line:#2c2d33;--accent:#7aa2ff;--on-accent:#0b1430;--bad:#f97066}}",
  "*{box-sizing:border-box}",
  "body{margin:0;min-height:100vh;font:15px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;background:var(--bg);color:var(--fg);display:flex;flex-direction:column;align-items:center;padding:48px 16px}",
  ".brand{display:flex;align-items:center;gap:8px;font-size:20px;font-weight:600;margin:0 0 24px;color:var(--fg)}",
  ".brand svg{width:28px;height:28px;fill:var(--accent)}",
  ".card{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px 24px;box-shadow:0 1px 3px rgb(0 0 0/.06)}",
  "h1{font-size:20px;line-height:1.3;margin:0 0 16px;text-align:center}",
  "p{margin:0 0 12px}",
  "b,code{overflow-wrap:anywhere}",
  "code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:color-mix(in srgb,var(--fg) 7%,transparent);padding:1px 4px;border-radius:4px}",
  "label{display:block;font-size:14px;font-weight:500}",
  "input:not([type=hidden]){display:block;width:100%;margin-top:4px;padding:10px 12px;font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:8px}",
  "input:focus-visible,button:focus-visible,a.btn:focus-visible{outline:2px solid color-mix(in srgb,var(--accent) 60%,transparent);outline-offset:2px}",
  "input[name=code]{text-align:center;font-size:20px;letter-spacing:.12em;text-transform:uppercase}",
  "button,a.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:44px;margin:0 0 10px;padding:10px 16px;font:inherit;font-weight:500;"
    + "text-decoration:none;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:8px;cursor:pointer}",
  "button:hover,a.btn:hover{background:color-mix(in srgb,var(--fg) 5%,var(--card))}",
  "button.primary,a.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}",
  "button.primary:hover,a.btn.primary:hover{background:color-mix(in srgb,var(--accent) 88%,#000)}",
  "a.btn.google{background:#fff;color:#1f1f1f;border-color:#747775}",
  "a.btn.google:hover{background:#f2f2f2}",
  "a.btn svg{width:18px;height:18px;flex:none}",
  ".actions{display:flex;flex-direction:column;margin-top:16px}",
  ".or{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:13px;margin:6px 0 16px}",
  ".or::before,.or::after{content:'';flex:1;border-top:1px solid var(--line)}",
  ".note{color:var(--muted);font-size:13px;text-align:center;margin:16px 0 0}",
  "#m:empty{display:none}#m{color:var(--bad);font-size:14px}",
  "@media (max-width:480px){body{padding:24px 12px}.card{padding:22px 16px;border-radius:10px}}",
].join("");

/** The Orcie mark (apps/web/src/Icons.tsx Logo). */
export const LOGO_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="M12 2.5a9.5 9.5 0 100 19 9.5 9.5 0 000-19zm0 4a5.5 5.5 0 110 11 5.5 5.5 0 010-11z"/><circle cx="12" cy="12" r="2.5"/></svg>`;

/** Google's G mark, for the "Continue with Google" button (its branding guidelines: the mark on white, at the start). */
export const GOOGLE_G = `<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">`
  + `<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>`
  + `<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>`
  + `<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>`
  + `<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

/** The whole page around an escaped title and a body. */
export const pageHtml = (lang: string, title: string, body: string): string =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
  + `<meta name="color-scheme" content="light dark"><title>${title}</title><style>${PAGE_STYLE}</style></head>`
  + `<body><p class="brand">${LOGO_SVG}Orcie</p><main class="card"><h1>${title}</h1>${body}</main></body></html>`;
