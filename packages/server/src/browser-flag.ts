// The agent browser (B2) is held back until the sidecar can't be escaped from inside (backend review of 6709669: the MCP
// server's code-running tool, the CDP proxy's block list, the raw debug port, VNC and xdotool). While false, the server refuses
// `browser: true` with 409 `browser_unavailable`, starts no sidecar and gives no turn the browser, even for an agent whose stored
// `browser` is already true. Turning it on is its own one-line commit, after QA's browser.spec passes.
export const BROWSER_AVAILABLE = false;
