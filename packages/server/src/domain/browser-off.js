export function createBrowserOffNotice(d) {
    const noticed = new Set();
    return (agentId, off) => {
        if (!off) {
            noticed.delete(agentId);
            return;
        }
        d.audit.record({ kind: "browser.off", agentId, detail: `${off.code}; sidecar ${off.removal}` }, d.clock.now());
        if (noticed.has(agentId))
            return;
        const a = d.store.agent(agentId);
        if (!a)
            return;
        noticed.add(agentId);
        const why = off.code === "wrong_profile"
            ? "its browser isn't running under the orcie-browser AppArmor profile (wrong_profile). Load the profile as described in the setup notes, then turn the browser on again."
            : "its browser stopped right after starting (browser_start_failed). Check the browser container's log, then turn the browser on again.";
        d.store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", text: `${a.name} is working without its browser: ${why}` });
    };
}
