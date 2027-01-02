// #183 (D140d slice 2b, web half): a platform notice in the person's language. The server sends each notice's sentence in English
// (`text`, which older clients and the CLI show) plus a stable `noticeReason` and the words it is built from (`noticeParams`). In
// English the page keeps showing the server's own words, unchanged; in another language it builds the sentence from the reason and
// the params. A reason it doesn't know, or params that don't fill the sentence, keep the server's English, so nothing is ever blank.
// Params are plain text: the sentence is a string, never markup. Same pattern as doctorText. Author: automapal-orcie-fe-2.
import { isNoticeReason, PROVIDERS, type NoticeParams, type NoticeReason } from "@orcie/contract";
import { getLocale, t, type TKey } from "./i18n";

const providerName = (id: string | number | undefined): string | undefined =>
  typeof id === "string" ? PROVIDERS[id]?.name ?? id : undefined;

/** Words joined the way the language joins a list ("A 或 B"). */
function either(xs: readonly string[]): string {
  try { return new Intl.ListFormat(getLocale(), { style: "long", type: "disjunction" }).format(xs); } catch { return xs.join(" / "); }
}

/** The catalog key and the words for a reason, or undefined when its sentence can't be built from these params. */
function sentence(reason: NoticeReason, p: NoticeParams): { key: TKey; vars: Record<string, string | number> } | undefined {
  const vars: Record<string, string | number> = { ...p };
  let key = `notice.reason.${reason}`;
  switch (reason) {
    case "turn.model_not_supported": {
      const prov = typeof p["provider"] === "string" ? PROVIDERS[p["provider"]] : undefined;
      if (!prov?.supported?.length) return undefined;
      vars["provider"] = prov.name; vars["supported"] = either(prov.supported);
      break;
    }
    case "agent.model_retired": case "agent.model_other_provider": case "agent.switched_provider":
      if (p["provider"] !== undefined) vars["provider"] = providerName(p["provider"])!;
      break;
    case "agent.switch_failed": case "agent.switch_failed_kept":
      if (p["provider"] !== undefined) vars["provider"] = providerName(p["provider"])!;
      if (p["from"] !== undefined) vars["from"] = providerName(p["from"])!;
      break;
    case "limit.daily_reached":
      if (p["kind"] !== "tokens" && p["kind"] !== "actions") return undefined;
      key = `notice.reason.limit.daily_reached.${p["kind"]}`;
      if (typeof p["limit"] === "number") vars["limit"] = p["limit"].toLocaleString(getLocale());
      break;
    // Q80 #1007 1c [automapal-orcie-be-3]: the limit notices name the provider; older ones carry none and keep the plain sentence.
    case "turn.provider_limit": case "turn.provider_limit_until":
      if (typeof p["provider"] === "string") { key = `${key}.named`; vars["provider"] = providerName(p["provider"])!; }
      break;
    case "turn.container_down": // older notices carry no cause: they keep the plain sentence
      if (typeof p["cause"] === "string" && ["not_running", "no_port", "no_connect", "http"].includes(p["cause"])) key = `notice.reason.turn.container_down.${p["cause"]}`;
      break;
    case "agent.web_browser_default_on":
      if (typeof p["names"] === "string" && typeof p["more"] === "number") vars["names"] = t("notice.reason.agent.web_browser_default_on.more", { names: p["names"], more: p["more"] });
      break;
    // #210 (3) [automapal-orcie-be-3]: in a room the build notice names no agent (one for all of them there).
    case "turn.images_building":
      if (p["agent"] === undefined) key = "notice.reason.turn.images_building.room";
      break;
    case "room.agent_removed_by_host":
      if (p["agent"] === undefined) key = "notice.reason.room.agent_removed_by_host.anon";
      break;
    // Q172 [automapal-orcie-be-3]: an agent the server no longer knows is sent without a name; say "an agent", not the English.
    case "room.external_refused_by_host":
    case "member.dm_limit_owner":
      if (p["agent"] === undefined) key = `notice.reason.${reason}.anon`;
      break;
    case "turn.provider_signed_out": {
      // #474 slice 2: when the account is known (by the notice or the agent's account label), name it.
      const account = typeof p["account"] === "string" && p["account"] !== "" ? p["account"] : undefined;
      if (account !== undefined) {
        const prov = typeof p["provider"] === "string" ? providerName(p["provider"]) : undefined;
        key = prov !== undefined ? "notice.reason.turn.provider_signed_out.account" : "notice.reason.turn.provider_signed_out.accountOnly";
        vars["account"] = account;
        if (prov !== undefined) vars["provider"] = prov;
      }
      break;
    }
    case "todo.done": case "todo.rework": case "todo.rejected": case "request.answered": case "room.status_report": // byo-agents §9.4/§9.5: the answer or report itself [automapal-orcie-be-4]
      // #1669: a result with the person's note keeps the server's English, which holds the whole note. [automapal-orcie-be]
      if (p["noted"] !== undefined) return undefined;
      break;
    default: break;
  }
  // Every {slot} in the sentence must be filled, or the server's English stays.
  const template = t(key as TKey);
  if (template === key) return undefined;
  for (const m of template.matchAll(/\{(\w+)\}/g)) if (vars[m[1]!] === undefined || vars[m[1]!] === "") return undefined;
  return { key: key as TKey, vars };
}

function paramsOf(raw: unknown): NoticeParams {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string | number] => typeof e[1] === "string" || (typeof e[1] === "number" && Number.isFinite(e[1]))))
    : {};
}

/** A notice in the current language from its reason and params; undefined in English, or when the server's own text should stay. */
export function reasonText(m: { noticeReason?: unknown; noticeParams?: unknown }): string | undefined {
  if (getLocale() === "en" || !isNoticeReason(m.noticeReason)) return undefined;
  const s = sentence(m.noticeReason, paramsOf(m.noticeParams));
  return s ? t(s.key, s.vars) : undefined;
}

/**
 * #474 slice 2: a turn refused because its provider account is signed out. When the account is named (in the notice's
 * params or from the agent's account label), build the sentence in the current language, English included, so it names
 * both the agent and the account; undefined keeps the server's own sentence. [automapal-orcie-fe-4]
 */
export function signedOutAccountText(m: { noticeReason?: unknown; noticeParams?: unknown }, account?: string): string | undefined {
  if (!isNoticeReason(m.noticeReason) || m.noticeReason !== "turn.provider_signed_out") return undefined;
  const p = paramsOf(m.noticeParams);
  const named = account ?? (typeof p["account"] === "string" ? p["account"] : undefined);
  if (named === undefined || named === "") return undefined;
  const s = sentence("turn.provider_signed_out", { ...p, account: named });
  return s ? t(s.key, s.vars) : undefined;
}
