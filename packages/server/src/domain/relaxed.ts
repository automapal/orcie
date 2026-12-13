/**
 * D102 relaxed mode: the owner's answers to the row's two questions, one check each, so a changed answer is one line.
 * #102 (o2): in relaxed mode every container agent gets the vault tools, whatever its provider (Codex, Gemini included).
 * #103 (o2): turns a linked Orcie's people or agents stand behind (D101) are relaxed too.
 */
export const RELAXED_VAULT_ALL_PROVIDERS = true;
export const RELAXED_LINKED_ORCIES = true;
/** The row's (c): in relaxed mode these providers' agents get the browser too (their runner drives it: codex.ts). Not Gemini yet. */
export const RELAXED_BROWSER_PROVIDERS: readonly string[] = ["openai", "gemini", "openrouter"];
/** D104 (owner, 2026-12-09, "Do it"): a guest agent's turns in a shared (C4 mirror) room follow its own Orcie's relaxed mode. */
export const GUEST_TURNS_FOLLOW_RELAXED = true;
