// D93 numbers: how often would an agent's next owner-DM turn be tainted, and what does the taint check cost per turn?
// Run it on a COPY of orcie.db (it opens the copy through the normal delivery store, which may add WAL files). It prints counts
// and timings only: no message text, no names, no ids.
//   node tools/d93-taint-stats.mjs <copy-of-data-dir> [workspaceId]      (needs `npm run build` in packages/server)
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { openSqliteDelivery } from "../packages/server/dist/adapters/sqlite-delivery.js";
import { openSqliteMemory } from "../packages/server/dist/adapters/sqlite-memory.js";
import { buildMemoryBlock } from "../packages/server/dist/domain/memory-block.js";
import { createReview } from "../packages/server/dist/domain/review.js";

const src = process.argv[2];
if (!src) { console.error("usage: d93-taint-stats.mjs <copy-of-data-dir> [workspaceId]"); process.exit(2); }
// A live data dir has -wal/-shm files next to orcie.db: refuse it. Use a consistent `sqlite3 ... .backup` copy instead.
if (existsSync(join(src, "orcie.db-wal")) || existsSync(join(src, "orcie.db-shm"))) { console.error("refusing: orcie.db-wal/-shm exist (a live database?). Make a .backup copy and run on that."); process.exit(2); }
// The argument is never opened for writing: the script works on its own temp copy of orcie.db and deletes it at the end.
const dir = mkdtempSync(join(tmpdir(), "d93-stats-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130)); // "exit" then removes the copy
copyFileSync(join(src, "orcie.db"), join(dir, "orcie.db"));
const raw = new DatabaseSync(join(dir, "orcie.db"), { readOnly: true });
const ws = process.argv[3] ?? raw.prepare("SELECT workspace_id AS w FROM agents LIMIT 1").get()?.w;
if (!ws) { console.log("no agents"); process.exit(0); }
const agents = raw.prepare("SELECT id, name, dm_id FROM agents WHERE workspace_id=?").all(ws);
const delivery = openSqliteDelivery(dir, ws);
const names = new Map(agents.map((a) => [a.id, a.name]));
const review = createReview({ src: delivery.review, agentName: (id) => names.get(id), members: (c) => delivery.members(c), isMirror: () => false, peerLabel: () => undefined });
const ownerTurns = raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE workspace_id=? AND conversation_id IN (SELECT dm_id FROM agents WHERE workspace_id=?) AND sender_role='owner' AND (sender_org IS NULL OR sender_org='')").get(ws, ws).n;
const memory = openSqliteMemory(dir, ws);
const BLOCK_CONVS = 33; // 25 "meanwhile" + 8 "related" at most
const lastAt = raw.prepare("SELECT MAX(seq) AS s FROM messages WHERE workspace_id=? AND conversation_id=?");
let own = 0, pulledOnly = 0, clean = 0, shownOwn = 0, shownPulledOnly = 0, shownClean = 0, shownLines = 0, convTainted = 0, convTotal = 0;
const passMs = [], callMs = [];
for (const a of agents) {
  const convs = raw.prepare("SELECT conversation_id AS c FROM delivery_positions WHERE workspace_id=? AND agent_id=?").all(ws, a.id)
    .map((r) => r.c).filter((c) => c !== a.dm_id)
    .map((c) => ({ c, s: lastAt.get(ws, c)?.s ?? 0 })).sort((x, y) => y.s - x.s).slice(0, BLOCK_CONVS).map((x) => x.c);
  const t0 = performance.now();
  let pulled = false;
  for (const c of convs) { const t1 = performance.now(); const t = review.tainting(c, a.id).tainted; callMs.push(performance.now() - t1); convTotal++; if (t) { pulled = true; convTainted++; } }
  passMs.push(performance.now() - t0);
  // Per line: what the D93 memory block would show this agent in a fresh DM session, and whether any shown line is unreviewed.
  const sources = [];
  buildMemoryBlock(memory, { agentId: a.id, conversationId: a.dm_id, prompt: "", sessionIsNew: true, sources });
  const by = new Map();
  for (const l of sources) (by.get(l.conversationId) ?? by.set(l.conversationId, []).get(l.conversationId)).push(l.seq);
  shownLines += sources.length;
  const shownPulled = [...by].some(([c, seqs]) => review.tainting(c, a.id, seqs).tainted);
  const mine = review.tainting(a.dm_id, a.id).tainted;
  if (mine) shownOwn++; else if (shownPulled) shownPulledOnly++; else shownClean++;
  if (mine) own++; else if (pulled) pulledOnly++; else clean++;
}
const q = (xs, p) => xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : 0;
const f = (n) => n.toFixed(2);
console.log(JSON.stringify({
  agents: agents.length,
  ownerPostsInOwnerDms: ownerTurns, // past owner turns held in the journal, for proportion
  nextOwnerDmTurn: { taintedByOwnDm: own, taintedOnlyByPulledConversations: pulledOnly, clean },
  perLine: { note: "only the lines the memory block would show (fresh DM session) count", taintedByOwnDm: shownOwn, taintedOnlyByShownLines: shownPulledOnly, clean: shownClean, shareTainted: agents.length ? Number(((shownOwn + shownPulledOnly) / agents.length).toFixed(3)) : 0, linesShownFromOtherConversations: shownLines },
  perConversationUpperBoundShare: agents.length ? Number(((own + pulledOnly) / agents.length).toFixed(3)) : 0,
  conversationsChecked: convTotal, conversationsWithUnreviewedLines: convTainted,
  taintingCallMs: { p50: f(q(callMs, 0.5)), p95: f(q(callMs, 0.95)), max: f(Math.max(0, ...callMs)) },
  perTurnPassMs: { p50: f(q(passMs, 0.5)), p95: f(q(passMs, 0.95)), max: f(Math.max(0, ...passMs)) },
}, null, 1));
