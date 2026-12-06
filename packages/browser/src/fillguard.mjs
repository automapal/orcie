// D67, QA's rules for vault_fill (the server, not the model, puts a saved login into the open page). QA showed four ways the
// agent could read a filled password back: a snapshot, a page script, a listener set before the fill, and the request it sends.
// Codex has no hook that stops a tool call, so this is enforced here, in the sidecar's MCP bridge, for every agent:
//
// Rule 1: only fill a page the agent hasn't scripted. Once the agent runs a page script (browser_evaluate) on an origin, a fill on
//   that origin is refused (`page_scripted`) for as long as this browser profile lives: a script can leave a listener, a service
//   worker or an opener reference behind that outlives one document. The origins of every open page at the time count, before
//   and after the script runs. Kept on disk with the profile.
// Rule 2: after a fill, no page can be scripted while the filled document is still open in its tab (a same-origin tab could
//   reach it through window.opener; the back/forward cache is off, so going back loads it again, empty), nothing can be saved
//   to a file, and the filled values are
//   blanked in everything the MCP server returns (snapshot, network requests and their bodies, console) until the browser
//   restarts, in the forms they take in a page, a URL, a form body or JSON.
// Rule 3 (the network held to the entry's host) is D69's proxy hold. Rule 4 (a real Chromium) is the e2e spec d67-fill-guard.

export const SCRIPT_TOOLS = ["browser_evaluate"];
/**
 * Tools that show the page as an image (QA on b0c64b2). Blanking can't reach pixels: after a fill the agent could click the
 * page's "Show password" control and take a screenshot, so a screenshot is refused while a filled document is open.
 */
export const IMAGE_TOOLS = ["browser_take_screenshot"];
export const BLANK = "[password]";

/** Each form a value takes in page text, a URL or form body, or JSON, longest first so a longer form is replaced whole. */
export function valueForms(v) {
  if (typeof v !== "string" || v.length === 0) return [];
  const enc = encodeURIComponent(v);
  const html = v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const forms = new Set([v, enc, enc.replace(/%20/g, "+"), JSON.stringify(v).slice(1, -1), html, encodeURI(v)]);
  // Base64 (HTTP Basic auth, a base64 form field), standard and URL-safe, padded and not. Not for a value under 4 characters,
  // whose base64 is short enough to blank unrelated text.
  if (v.length >= 4) {
    const b = Buffer.from(v, "utf8").toString("base64");
    const u = b.replace(/\+/g, "-").replace(/\//g, "_");
    for (const f of [b, u]) { forms.add(f); forms.add(f.replace(/=+$/, "")); }
  }
  // Percent-encoding is case-insensitive (%2f and %2F): both.
  for (const f of [...forms]) if (/%[0-9A-F]{2}/.test(f)) forms.add(f.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Replaces every form of every value in a string. */
export function blankText(s, values) {
  let out = s;
  for (const v of values) for (const f of valueForms(v)) if (out.includes(f)) out = out.split(f).join(BLANK);
  return out;
}

/** Every string in a parsed JSON value (keys too), blanked. */
export function blankDeep(x, values, depth = 0) {
  if (typeof x === "string") return blankText(x, values);
  if (depth > 64 || x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map((e) => blankDeep(e, values, depth + 1));
  const o = {};
  for (const [k, v] of Object.entries(x)) o[blankText(k, values)] = blankDeep(v, values, depth + 1);
  return o;
}

const hasFileArg = (args) => !!args && typeof args === "object" && Object.keys(args).some((k) => /file/i.test(k));
const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : undefined; } catch { return undefined; } };

/**
 * The guard. `page` answers two questions over the sidecar's own CDP session: `loaderOf(targetId)` the top document a tab shows
 * now (undefined once the tab is gone), and `urls()` every open page's URL. `store` keeps the scripted origins with the profile.
 */
export function createFillGuard(store = { load: () => [], save: () => {} }) {
  const scripted = new Set((() => { try { const v = store.load(); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } })());
  const filledDocs = new Map(); // targetId -> loaderId of the document filled in that tab
  const values = new Set();
  const noteOrigins = async (page) => {
    const before = scripted.size;
    for (const u of await page.urls().catch(() => [])) { const o = originOf(u); if (o) scripted.add(o); }
    if (scripted.size !== before) try { store.save([...scripted]); } catch { /* kept in memory */ }
  };
  return {
    /** Before a tools/call is forwarded. A refusal is {allow:false, reason}. */
    async before(name, args, page) {
      if (values.size > 0 && hasFileArg(args)) return { allow: false, reason: "saving browser output to a file is refused after vault_fill" };
      const image = IMAGE_TOOLS.includes(name);
      if (!SCRIPT_TOOLS.includes(name) && !image) return { allow: true };
      for (const [tid, lid] of [...filledDocs]) {
        let cur;
        try { cur = await page.loaderOf(tid); } catch { return { allow: false, reason: "the browser could not be checked; try again" }; }
        if (cur === undefined) { filledDocs.delete(tid); continue; }
        if (cur === lid) {
          return { allow: false, reason: image
            ? "screenshots are refused while a page vault_fill filled is open; navigate that tab to another page first"
            : "page scripts are refused while a page vault_fill filled is open; navigate that tab to another page first" };
        }
        filledDocs.delete(tid); // that tab moved on
      }
      if (image) return { allow: true };
      // Counted before it runs: whatever it leaves behind is there from now on.
      await noteOrigins(page);
      return { allow: true };
    },
    /** After a script's answer: it may have navigated or opened pages. */
    async after(name, page) { if (SCRIPT_TOOLS.includes(name)) await noteOrigins(page); },
    /** Rule 1, at fill time. */
    scripted: (origin) => scripted.has(origin),
    /** A fill went in: that document is closed to scripts, and its values are blanked from now on. */
    filled(targetId, loaderId, secret, account) {
      if (typeof targetId === "string" && typeof loaderId === "string") filledDocs.set(targetId, loaderId);
      if (typeof secret === "string" && secret.length > 0) {
        values.add(secret);
        // The account isn't secret (the owner's own address, shown on the page anyway), but HTTP Basic auth carries
        // base64(account:secret), which only matches as a whole.
        if (typeof account === "string" && account.length > 0) values.add(`${account}:${secret}`);
      }
    },
    /** One line from the MCP server to the agent, blanked if a filled value is held. */
    outLine(line) {
      if (values.size === 0) return line;
      try { return JSON.stringify(blankDeep(JSON.parse(line), [...values])); } catch { return blankText(line, [...values]); }
    },
    /** The browser restarted: no document or value from before exists any more. The scripted origins stay (the profile does). */
    reset() { filledDocs.clear(); values.clear(); },
    get holding() { return values.size > 0; },
  };
}
