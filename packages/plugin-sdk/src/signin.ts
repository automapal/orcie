// #1632 (d1632 §2-§4) [automapal-orcie-be-3]: the reply a sign-in port's `signin.complete` gives (api 1.2), for a plugin that
// speaks the `signin.*` calls itself. The host keys the person by (plugin source, `tenant`, `sub`), never by email: give `tenant`
// when one install serves more than one directory. `groups` are the source's group names, which the owner's group → role map
// reads on every sign-in. A 1.1 reply `{sub, email?, name?}` still works unchanged.
import type { PluginHostCalls } from "@orcie/contract";

/** What `signin.complete` answers: the identity, or a refusal. */
export type SigninCompleteResult = PluginHostCalls["signin.complete"][1];
/** The person the source vouches for. */
export type SigninIdentity = Extract<SigninCompleteResult, { sub: string }>;
/** d1632 §4: a refusal the sign-in page shows as "‹label› said: ‹message›", in the person's language, else en. */
export type SigninRefusal = Extract<SigninCompleteResult, { error: string }>;

/** A refusal code: a short lowercase id; the host audits the code only, and reads any other code as `bad_reply`. */
export const SIGNIN_REFUSAL_CODE = /^[a-z][a-z0-9_]{0,31}$/;
/** The host shows at most this many characters of each message, as plain text (HTML in it shows as text, controls are dropped). */
export const SIGNIN_REFUSAL_MAX_CHARS = 200;

/**
 * Build a `signin.complete` refusal, e.g. `return signinRefusal("no_access", { en: "Ask IT for access", "zh-CN": "请联系 IT" })`.
 * Throws on a code the host would not take, so the mistake shows in the plugin's own tests.
 */
export function signinRefusal(code: string, message?: SigninRefusal["message"]): SigninRefusal {
  if (!SIGNIN_REFUSAL_CODE.test(code)) throw new Error(`signinRefusal: "${code}" is not a refusal code (${SIGNIN_REFUSAL_CODE.source})`);
  return message === undefined ? { error: code } : { error: code, message };
}
