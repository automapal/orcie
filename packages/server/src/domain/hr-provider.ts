// D138c: which provider the HR agent is first created on. The first signed-in one in the order Claude, then DeepSeek; with neither
// signed in it stays Claude (the page asks for the sign-in). Only used when HR doesn't exist yet: an HR already hired is never moved
// here (the owner switches it, D100). Author: automapal-backend-dev-2.
import { defaultModel } from "@orcie/contract";

export interface HrChoice { readonly providerId: "claude" | "deepseek"; readonly model: string }

/** `has(id)` is whether that provider has a stored sign-in; `claudeModel` is the configured Claude model (default "sonnet"). */
export function hrProviderFor(has: (providerId: string) => boolean, claudeModel: string): HrChoice {
  if (!has("claude") && has("deepseek")) return { providerId: "deepseek", model: defaultModel("deepseek") ?? "deepseek-flash" };
  return { providerId: "claude", model: claudeModel };
}
