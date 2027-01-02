// D153 (owner #1704) [automapal-orcie-fe-2]: what a co-owner owns, in words, for an invite row, an invite link and People.
// Named from the agent list like D125's old managesLine: an agent it can't name is counted, never shown by id.
import type { OwnerScope } from "./api";
import { t } from "./i18n";

const named = (ids: readonly string[], agents: readonly { id: string; name: string }[] | undefined): string | undefined => {
  const names = ids.flatMap((id) => { const a = agents?.find((x) => x.id === id); return a ? [a.name] : []; });
  if (names.length === 0) return undefined;
  const shown = names.slice(0, 5), rest = ids.length - shown.length;
  const list = shown.join(t("people.listSep"));
  return rest > 0 ? t("people.manages.more", { names: list, count: rest }) : list;
};

/** "Owns all of this Orcie" for a full co-owner (no scope), else its groups and agents. */
export function ownerScopeLine(scope: OwnerScope | undefined, agents: readonly { id: string; name: string }[] | undefined): string {
  if (!scope) return t("people.scope.full");
  const part = (ids: readonly string[], kind: "agents" | "groups"): string | undefined => {
    if (ids.length === 0) return undefined;
    const names = named(ids, agents);
    return names !== undefined ? t(`people.scope.${kind}.named`, { count: ids.length, names }) : t(`people.scope.${kind}.unnamed`, { count: ids.length });
  };
  const groups = part(scope.orgNodes, "groups"), own = part(scope.agents, "agents");
  return groups && own ? t("people.scope.both", { groups, agents: own }) : groups ?? own ?? t("people.scope.full");
}
