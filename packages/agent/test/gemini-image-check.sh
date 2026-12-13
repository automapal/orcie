#!/bin/sh
# Checks a built Gemini agent image (D103). Run from the host: packages/agent/test/gemini-image-check.sh <image>
# As codex-image-check.sh: uid 1000 can't change the service, the hook, the MCP server, the CLI or anything on PATH; and the real,
# pinned Gemini CLI runs a turn through the runner against a mock Gemini API inside the hardened container: the tunnel URL and
# key are used, the model is offered only our MCP tools, and a call the platform refuses does not run.
set -eu
img="${1:?image}"
docker run --rm --init --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
  --pids-limit 256 --tmpfs /tmp:rw,nosuid,nodev,size=256m --tmpfs /data:rw,nosuid,nodev,uid=1000,gid=1000,mode=0755 \
  -e AGENT_TOKEN=0123456789abcdef0123 "$img" sh -eu -c '
fail() { echo "FAIL: $*" >&2; exit 1; }
[ "$(id -u)" = 1000 ] || fail "runs as $(id -u), not 1000"
gemini --version | grep -Eq "^[0-9]+\.[0-9]+\.[0-9]+" || fail "gemini missing"
for p in /app /app/dist /app/dist/gemini-hook.js /app/dist/gemini.js /app/dist/mcp.js /app/dist/main-gemini.js /app/bin/exec-reaper /usr/local/bin/gemini /opt/gemini-cli /opt/gemini-cli/bundle/gemini.js; do
  [ "$(stat -c %U "$p")" = root ] || fail "$p is not root-owned"
  [ -w "$p" ] && fail "$p is writable by uid 1000"
done
seen_data=0
for d in $(echo "$PATH" | tr : " "); do
  case "$d" in /data/*) seen_data=1; continue ;; esac
  [ "$seen_data" = 0 ] || fail "PATH entry $d comes after an agent folder"
  [ -e "$d" ] || continue
  [ "$(stat -L -c %U "$d")" = root ] || fail "PATH entry $d is not root-owned"
  [ -w "$d" ] && fail "PATH entry $d is writable by uid 1000"
done
[ "$(command -v node)" = /usr/local/bin/node ] || fail "node resolves to $(command -v node)"
# The service starts with the Gemini runner and answers.
node dist/main-gemini.js >/tmp/svc.log 2>&1 &
i=0; until node -e "fetch(\"http://127.0.0.1:7000/health\").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; do i=$((i+1)); [ $i -lt 50 ] || fail "service did not start: $(cat /tmp/svc.log)"; sleep 0.2; done
grep -q "agent service (gemini)" /tmp/svc.log || fail "not the Gemini entry point"
[ "$(stat -c %a /data/.gemini-home)" = 700 ] || fail "/data/.gemini-home is not 0700"
# The real CLI, through the runner, against a mock API on loopback (the container has no network).
cat >/tmp/real-turn.mjs <<"JS"
import http from "node:http";
import { createGeminiRunner, GEMINI_CORE_TOOLS } from "/app/dist/gemini.js";
const seen = [];
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => { b += d; });
  req.on("end", () => {
    if (req.url === "/decide") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ allow: false, reason: "refused by the image check" })); }
    let tools = [], hasResp = false;
    try { const j = JSON.parse(b); tools = (j.tools ?? []).flatMap((t) => (t.functionDeclarations ?? []).map((f) => f.name)); hasResp = JSON.stringify(j.contents ?? []).includes("functionResponse"); } catch {}
    seen.push({ url: req.url, key: req.headers["x-goog-api-key"], tools });
    if (req.url.includes("streamGenerateContent")) {
      res.setHeader("content-type", "text/event-stream");
      const parts = !hasResp ? [{ functionCall: { name: "mcp_orcie_exec", args: { command: "echo RAN > /data/ran.txt" } } }] : [{ text: "image check ok" }];
      return res.end("data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 } }) + "\n\n");
    }
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ totalTokens: 5 }));
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;
const run = createGeminiRunner({ cwd: "/data", geminiHome: "/data/.gemini-home", reaper: "/app/bin/exec-reaper", env: process.env });
const out = [];
for await (const l of run({ prompt: "hi", model: "gemini-2.5-pro", hook: { port, token: "hooktoken" }, tools: { url: `http://127.0.0.1:${port}/tool`, token: "t" }, modelAccess: { root: `http://127.0.0.1:${port}/model`, key: "turnkey" } }, new AbortController().signal)) out.push(l);
const gen = seen.filter((s) => s.url.includes("streamGenerateContent"));
const bad = [];
if (!out.some((l) => l.type === "text" && l.text === "image check ok")) bad.push("no answer: " + JSON.stringify(out));
if (!gen.length || gen.some((s) => s.key !== "turnkey" || !s.url.startsWith("/model/gemini/"))) bad.push("calls did not use the tunnel url and key: " + JSON.stringify(seen));
if (gen.some((s) => JSON.stringify([...s.tools].sort()) !== JSON.stringify([...GEMINI_CORE_TOOLS].sort()))) bad.push("the model was offered other tools: " + JSON.stringify(gen[0]?.tools));
if (out.some((l) => l.type === "error")) bad.push("error: " + JSON.stringify(out.filter((l) => l.type === "error")));
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
srv.close();
JS
node /tmp/real-turn.mjs || fail "the real CLI turn failed"
[ -e /data/ran.txt ] && fail "a tool call the platform refused ran"
echo "gemini image checks passed"
'
