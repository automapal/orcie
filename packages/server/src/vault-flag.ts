// Whether the vault (V, spec 07.2, D37/D39) is on. It stays off until the D39 hook test passes on Docker and the
// real-login hook run on the Mac is recorded. scripts/release-brew.sh reads this line at the release commit: anything
// other than exactly the line below counts as on and holds the release until both checks pass. Keep it one literal line.
export const VAULT_ENABLED = true;
// D67 vault_fill: off until QA's four rules are in (no fill on a scripted page, reads blocked after a fill, the network held to the
// entry's host, real-Chromium tests). Off: not in any agent's tool list (packages/agent VAULT_FILL_ENABLED, kept equal by a test),
// refused here with "disabled", and the browser note points to vault_get before any browser step.
export const VAULT_FILL_ENABLED = false;
