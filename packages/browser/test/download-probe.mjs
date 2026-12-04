// Download probe for the browser sidecar (agent-browser.md c9dd7db, QA on bd2fd3e). Run inside the sidecar:
//   docker exec -i <sidecar> node --input-type=module - < packages/browser/test/download-probe.mjs
// As the agent's CDP client, it asks for downloads three ways (plain, for a new context, with a sessionId) and wrapped in
// Target.sendMessageToTarget, then has pages in a new context and in the default one download a file. It prints one JSON
// line: the reply to each request, and every downloaded file found under /browser and /tmp. Pass: wrapped is an error and
// downloadedFiles is empty. Against the old main.mjs (before bd2fd3e) the same probe wrote /browser/downloads/x.bin.
import { readdirSync, statSync } from "node:fs";
const ws = new WebSocket(`ws://127.0.0.1:${process.env.PROXY_PORT ?? 9223}/devtools/browser/orcie`);
let n = 0; const waits = new Map();
ws.onmessage = (e) => { const j = JSON.parse(e.data); if (j.id && waits.has(j.id)) { waits.get(j.id)(j); waits.delete(j.id); } };
const call = (method, params = {}, sessionId) => new Promise((r) => { const id = ++n; waits.set(id, r); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
await new Promise((r) => { ws.onopen = r; });
const page = `data:text/html,<a id=a href="data:application/octet-stream;base64,aGVsbG8=" download="x.bin">x</a><script>setTimeout(()=>document.getElementById('a').click(),300)</script>`;
const out = {};
out.plain = await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: "/browser/downloads" });
const { result: { browserContextId: ctx } } = await call("Target.createBrowserContext");
out.ctx = await call("Browser.setDownloadBehavior", { behavior: "allow", browserContextId: ctx, downloadPath: "/browser/downloads" });
const { result: { targetId } } = await call("Target.createTarget", { url: "about:blank", browserContextId: ctx });
const { result: { sessionId } } = await call("Target.attachToTarget", { targetId, flatten: true });
out.session = await call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: "/browser/downloads" }, sessionId);
out.wrapped = await call("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: 99, method: "Page.setDownloadBehavior", params: { behavior: "allow", downloadPath: "/browser/downloads" } }) });
await call("Page.navigate", { url: page }, sessionId);
const { result: { targetId: t2 } } = await call("Target.createTarget", { url: page }); // the default context too
await new Promise((r) => setTimeout(r, 4000));
const walk = (d) => { try { return readdirSync(d).flatMap((f) => { const p = `${d}/${f}`; return statSync(p).isDirectory() ? walk(p) : [p]; }); } catch { return []; } };
const files = [...walk("/browser"), ...walk("/tmp")];
console.log(JSON.stringify({ replies: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.error ? `error: ${v.error.message}` : "ok"])), downloadedFiles: files.filter((f) => /x\.bin|crdownload/.test(f)) }));
ws.close(); process.exit(0);
