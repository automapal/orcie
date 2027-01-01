// #644: the page a visitor gets when an Orcie can't be reached through its cloud address, in English and Simplified Chinese.
// Three cases, each told apart so the owner knows what to do:
//  - "off": the instance is online and linked, but cloud access is off in its Settings (served by the instance's tunnel client);
//  - "never": the name is linked, but the instance has never been seen by the cloud (served by the relay);
//  - "offline": linked and seen before, not connected now; the page says the day it was last seen (served by the relay).
// One static page: no script, no form, no link, no request of its own. Only the day (UTC) is shown, never the time: a visitor
// learns no more than "was on around then". Author: automapal-orcie-fe-3.

export type OfflineKind = "off" | "never" | "offline";
export type OfflineLang = "en" | "zh-CN";

const T = {
  en: {
    title: "Orcie isn't connected",
    off: "This Orcie is linked, but its cloud access is turned off.",
    never: "This Orcie is linked, but it hasn't connected to the cloud yet.",
    offline: "This Orcie isn't connected right now. It may be switched off or offline.",
    seen: (d: string) => `Last seen ${d}.`,
    owner: "If it's yours, to connect it:",
    // #665: the real switch, word for word: Settings > Connections > Automapal cloud (Q82: Settings opens on one section, and the
    // cloud section is under Connections), the button apps/web/src/i18n/*.json call settings.cloud.access.expose.
    step1: "On your own network, open Orcie, go to Settings > Connections > Automapal cloud, and click \u201cExpose it to the cloud\u201d.",
    // Q120: a Mac refuses `setup --server` (server-install.ts) and links with `orcie connect` (ops.ts setupCloudNext, connect-core).
    step2: (cmd: string, mac: string) => `Not linked yet? On the machine Orcie runs on, run ${cmd} (on a Mac, ${mac}) and open the cloud link it prints.`,
  },
  "zh-CN": {
    title: "Orcie 未连接",
    off: "这个 Orcie 已关联，但它的云端访问已关闭。",
    never: "这个 Orcie 已关联，但还没有连接过云端。",
    offline: "这个 Orcie 现在未连接，可能已关机或离线。",
    seen: (d: string) => `最近一次在线：${d}。`,
    owner: "如果这是你的 Orcie，按以下步骤连接：",
    step1: "在你自己的网络中打开 Orcie，进入“设置”>“连接”>“Automapal 云”，点击“向云端公开”。",
    step2: (cmd: string, mac: string) => `还没有关联？在运行 Orcie 的机器上运行 ${cmd}（Mac 上运行 ${mac}），然后打开它显示的云端链接。`,
  },
} as const;

/** The English line for the "off" case (kept for callers that check the text). */
export const OFF_TEXT_EN = T.en.off;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Simplified Chinese for a visitor whose browser puts any `zh` (other than Traditional) first among zh and en; English otherwise. */
export function pickLang(accept: unknown): OfflineLang {
  if (typeof accept !== "string" || accept.length > 512) return "en";
  const tags = accept.split(",").map((p, i) => {
    const [tag = "", ...params] = p.trim().toLowerCase().split(";");
    const q = params.map((x) => x.trim()).find((x) => x.startsWith("q="));
    const qv = q ? Number(q.slice(2)) : 1;
    return { tag, q: Number.isFinite(qv) ? qv : 0, i };
  }).filter((t) => t.q > 0 && (t.tag === "en" || t.tag.startsWith("en-") || t.tag === "zh" || t.tag.startsWith("zh-")));
  tags.sort((a, b) => b.q - a.q || a.i - b.i);
  const top = tags[0]?.tag;
  if (!top || !top.startsWith("zh")) return "en";
  return /^zh-(tw|hk|mo|hant)/.test(top) ? "en" : "zh-CN";
}

/** The day `ms` falls on (UTC), written for the language: "22 December 2026" / "2026年12月22日". */
export function seenDay(ms: number, lang: OfflineLang): string {
  const d = new Date(ms);
  if (lang === "zh-CN") return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
  return `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${d.getUTCFullYear()}`;
}

const CSS = "body{font-family:system-ui,sans-serif;line-height:1.5;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a;background:#fff}"
  + "h1{font-size:1.375rem;margin:0 0 .75rem}p{margin:.5rem 0}ol{margin:.5rem 0;padding-left:1.5rem}li{margin:.375rem 0}"
  + "code{font-family:ui-monospace,monospace;background:#f2f2f2;border-radius:4px;padding:.1em .35em;white-space:nowrap}"
  + ".seen{color:#555}@media (prefers-color-scheme:dark){body{color:#eee;background:#151515}code{background:#2a2a2a}.seen{color:#bbb}}";

/** The whole page. `lastSeen` (epoch ms) is shown only for "offline". */
export function offlinePage(kind: OfflineKind, lang: OfflineLang, lastSeen?: number): string {
  const t = T[lang];
  const cmd = "<code>sudo orcie setup --server</code>";
  const mac = "<code>orcie connect</code>";
  const seen = kind === "offline" && lastSeen !== undefined && Number.isFinite(lastSeen) && lastSeen > 0
    ? `<p class="seen">${esc(t.seen(seenDay(lastSeen, lang)))}</p>` : "";
  const steps = kind === "off" ? `<li>${esc(t.step1)}</li>` : `<li>${esc(t.step1)}</li><li>${esc(t.step2("\0", "\x01")).replace("\0", cmd).replace("\x01", mac)}</li>`;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${esc(t.title)}</title><style>${CSS}</style></head>`
    + `<body><main><h1>${esc(t.title)}</h1><p>${esc(t[kind])}</p>${seen}<p>${esc(t.owner)}</p><ol>${steps}</ol></main></body></html>`;
}

export const OFFLINE_CSP = "default-src 'none'; style-src 'unsafe-inline'";
export function offlineHeaders(body: string): Record<string, string> {
  return { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": OFFLINE_CSP, "x-content-type-options": "nosniff", "content-language": body.includes('lang="zh-CN"') ? "zh-CN" : "en", vary: "accept-language", "content-length": String(Buffer.byteLength(body)) };
}
/**
 * #388: the instance's mark on its answers while cloud access is off (TLS ended at the relay). The relay then doesn't count the
 * answer against its allowance for traffic without a session (the off page stays a 503, never the relay's 429); it sends its own
 * copy of the off page, never the instance's bytes, and strips the mark. [automapal-orcie-fe-3]
 */
export const OFF_MARK = "orcie-state";
export const OFF_MARK_VALUE = "off";
/** A WebSocket upgrade while off: the same 503 on both paths (raw TLS to the instance, and TLS ended at the relay). */
export const OFF_UPGRADE_RESPONSE = "HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n";
