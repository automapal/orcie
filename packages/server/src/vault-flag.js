// Whether the vault (V, spec 07.2, D37/D39) is on. It stays off until the D39 hook test passes on Docker and the
// real-login hook run on the Mac is recorded. scripts/release-brew.sh reads this line at the release commit: anything
// other than exactly the line below counts as on and holds the release until both checks pass. Keep it one literal line.
export const VAULT_ENABLED = false;
