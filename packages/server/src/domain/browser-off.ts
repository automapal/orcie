// D58(d), lead's decision on #96: an agent whose browser can't start safely still runs, with its browser off. The owner is told
// once in the agent's DM (and again only after a clean start in between); every refusal is audited with fixed words, never
// anything the sidecar wrote.
import type { AuditLog, BrowserOff, Clock, Store } from "../ports.js";

export function createBrowserOffNotice(d: { store: Pick<Store, "agent" | "append">; audit: AuditLog; clock: Clock }) {
  const noticed = new Set<string>();
  return (agentId: string, off: BrowserOff | undefined): void => {
    if (!off) { noticed.delete(agentId); return; }
    d.audit.record({ kind: "browser.off", agentId, detail: `${off.code}; sidecar ${off.removal}` }, d.clock.now());
    if (noticed.has(agentId)) return;
    const a = d.store.agent(agentId);
    if (!a) return;
    noticed.add(agentId);
    const why = off.code === "wrong_profile"
      ? "its browser isn't running under the orcie-browser AppArmor profile (wrong_profile). Load the profile as described in the setup notes, then turn the browser on again."
      : "its browser stopped right after starting (browser_start_failed). Check the browser container's log, then turn the browser on again.";
    d.store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", text: `${a.name} is working without its browser: ${why}` });
  };
}
