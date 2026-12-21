// #558 slice 2: which models a local endpoint offers in the hire and edit pickers. A local provider has no fixed list: each endpoint
// has its own, so the pickers show the chosen endpoint's models, with a mark on any whose tool probe failed (shown, not blocked).
import type { LocalEndpointModels } from "./api";
import type { ModelOption } from "./ModelSelect";

type Tr = (key: "local.toolsWarn", vars: { model: string }) => string;

/** The endpoint a picker is on: the chosen one if it still exists, else the first. */
export function pickEndpoint(by: Readonly<Record<string, LocalEndpointModels>> | undefined, accountId: string | undefined): string | undefined {
  if (by === undefined) return undefined;
  return accountId !== undefined && by[accountId] !== undefined ? accountId : Object.keys(by)[0];
}

/** The picker options for one endpoint's models. */
export function endpointOptions(e: LocalEndpointModels, tr: Tr, label: (m: string) => string = (m) => m): ModelOption[] {
  return e.models.map((m) => ({ value: m, label: e.toolsOk[m] === false ? tr("local.toolsWarn", { model: label(m) }) : label(m) }));
}
