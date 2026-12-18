// Which provider the HR agent is first created on (D138c), and, since D148 (owner, 2026-12-18: "no need to default to claude"),
// which one it follows to: the first signed-in provider in the contract's PROVIDER_ORDER, with that provider's default model
// (Claude's is the configured one). With nothing signed in HR is stored on Claude only because a row needs a provider; nothing
// names it (the page and HR's DM say "Sign in to an AI provider to start"). Authors: automapal-backend-dev-2, automapal-orcie-be-4.
import { defaultModel, firstSignedIn } from "@orcie/contract";

export interface HrChoice { readonly providerId: string; readonly model: string }

/** `has(id)` is whether that provider has a stored sign-in; `claudeModel` is the configured Claude model (default "sonnet"). */
export function hrProviderFor(has: (providerId: string) => boolean, claudeModel: string): HrChoice {
  const pid = firstSignedIn(has) ?? "claude";
  return { providerId: pid, model: pid === "claude" ? claudeModel : defaultModel(pid) ?? claudeModel };
}

/**
 * D148: where HR moves now, or undefined to stay. It moves only when its own provider isn't signed in and another one is; an HR the
 * owner put on a signed-in provider is never moved. `model` picks the model the account offers (see `followModel`).
 */
export function hrFollowTarget(current: string, signedIn: (providerId: string) => boolean): string | undefined {
  if (signedIn(current)) return undefined;
  const to = firstSignedIn(signedIn);
  return to !== undefined && to !== current ? to : undefined;
}
