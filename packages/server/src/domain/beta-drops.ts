// [automapal-orcie-be-3] Ported from PR 97.
// D46 betas amendment (lead, 2026-12-05): the pinned Claude CLI can switch a beta on by a remote flag, with no version change.
// A beta that isn't on CLIENT_BETAS is dropped from the call and the turn goes on. Each name is audited `model.beta_dropped` and
// told to the owner once per server run; the names are shown in `orcie status`. The names come from a container, so they
// arrive already cut down (model-proxy betaName), and only BETA_DROP_NAMES_MAX distinct names are ever kept.

/** Distinct dropped names kept per server run; past it, one more audit row and notice say there were more, then nothing. */
export const BETA_DROP_NAMES_MAX = 16;

export interface BetaDrops {
  /** A beta dropped from one of this agent's calls (name from betaName). */
  dropped(agentId: string, name: string): void;
  /** The names dropped since the server started, oldest first, and whether more were dropped than are kept. */
  list(): { names: string[]; more: boolean };
  /** Called once per new name, and once (name undefined) when the cap is first passed. */
  onNew(fn: (agentId: string, name: string | undefined) => void): void;
}

export function createBetaDrops(audit: (agentId: string, detail: string) => void, max = BETA_DROP_NAMES_MAX): BetaDrops {
  const names: string[] = [];
  const listeners: Array<(agentId: string, name: string | undefined) => void> = [];
  let more = false;
  const tell = (agentId: string, name: string | undefined) => {
    for (const fn of listeners) { try { fn(agentId, name); } catch { /* a notice that fails never fails the model call */ } }
  };
  return {
    dropped(agentId, name) {
      if (names.includes(name)) return;
      if (names.length >= max) {
        if (more) return;
        more = true;
        audit(agentId, `more than ${max} different betas dropped; further names are not recorded`);
        tell(agentId, undefined);
        return;
      }
      names.push(name);
      audit(agentId, name);
      tell(agentId, name);
    },
    list: () => ({ names: [...names], more }),
    onNew(fn) { listeners.push(fn); },
  };
}
