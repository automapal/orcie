// The one provider order for the web, the same as HR's pick on the server: the contract's PROVIDERS key order (claude, openai,
// openrouter, deepseek, gemini), signed-in ones first. An id the contract doesn't know goes last, in the order it came.
// [automapal-orcie-frontend]
import { PROVIDER_ORDER as ORDER } from "./contract";

const rank = (id: string) => { const i = ORDER.indexOf(id); return i < 0 ? ORDER.length : i; };
/** In the contract's order (stable: unknown ids keep their own order, after the known ones). */
export const inProviderOrder = <T extends { readonly id: string }>(all: readonly T[]): T[] => all.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p.id) - rank(b.p.id) || a.i - b.i).map((x) => x.p);
/** Signed-in providers first, each group in the contract's order. */
export const signedInFirst = <T extends { readonly id: string; readonly signedIn: boolean }>(all: readonly T[]): T[] => {
  const sorted = inProviderOrder(all);
  return [...sorted.filter((p) => p.signedIn), ...sorted.filter((p) => !p.signedIn)];
};
