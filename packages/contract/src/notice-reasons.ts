/**
 * #183 (D140d slice 2b): which sentence a platform notice (a system message) is, so the web can say it in the person's language.
 * `text` stays English (older clients and the CLI show it); `noticeParams` holds the words it is built from. The same pattern as
 * DOCTOR_CODES (slice 2a). Every notice the server posts carries one (a unit test fails on one without).
 *
 * Params are plain words and numbers, never markup: `agent` (an agent's name), `model`, `provider` (a provider id), `service` (a
 * vault entry's name, owner DM only), `from` (the model or provider before), `count`, `limit`, `day` (YYYY-MM-DD, UTC), `kind`
 * ("tokens" | "actions"), `id` (a request or task id), `title` (quoted, agent-written), `room`, `org`, `host` (an org label),
 * `status` (an HTTP status), `at` (a time, "14:05 UTC"), `name` (a person's or guest's name), `names` (a comma-separated list, with `more` for the rest).
 */
export const NOTICE_REASONS = [
  // Turns that could not run or failed
  "turn.provider_unavailable", "turn.provider_signed_out", "turn.no_provider_signed_in", "turn.model_not_supported", "turn.codex_model_not_supported",
  "turn.container_down", "turn.provider_limit", "turn.provider_limit_until", "turn.local_unreachable", "turn.host_folder_shared", "turn.host_not_claude", "turn.images_building", "turn.failed", "turn.no_answer",
  "turn.stopped_vault", "turn.restart_gave_up", "turn.model_reset",
  "turn.connector_rate_limited", "turn.connector_login_expired", "turn.connector_bad_reply", "turn.connector_timeout", "turn.connector_egress_refused",
  "turn.connector_unreachable", "turn.connector_service_error", "turn.connector_service_error_status", "turn.connector_redirect",
  // Limits and wakes
  "limit.daily_reached", "wake.cap_in_a_row", "wake.cap_today", "wake.missed_while_away",
  // Shared rooms and the vault
  "guest.tools_refused", "vault.granted_secret_hidden", "vault.ungranted_secret_hidden",
  // The owner's DM with an agent
  "agent.model_reset", "agent.model_retired", "agent.model_other_provider", "agent.switched_provider", "agent.switch_failed", "agent.switch_failed_kept",
  "agent.web_browser_default_on", "browser.no_capacity", "agent.disk_nearly_full", "browser.wrong_profile", "browser.start_failed",
  "agent.beta_dropped", "agent.betas_dropped_more",
  "request.expired", "request.dismissed", "task.held_for_approval", "task.blocked",
  "member.dm_limit", "member.dm_limit_owner",
  // Rooms, shared rooms (mirrors) and guests
  "room.agent_joined", "room.agent_left", "room.name_clash", "room.shared_from", "room.shared_with_org", "room.removed_by_host",
  "room.agent_removed_by_host", "room.pairing_cut", "room.ended_by_host", "room.guest_joined", "room.guest_left", "room.guest_slow", "room.not_delivered", "room.org_joined",
  "guest.cannot_answer", "guest.owner_cannot_answer",
  // #1669 [automapal-orcie-be]: a personal to-do's result in its source room (`id` is the to-do id, `name` the person who acted
  // or lost access, `count` the days). A result with B's note carries `noted: 1` and keeps the server's English, so the note is never cut.
  "todo.done", "todo.rework", "todo.rejected", "todo.withdrawn_access", "todo.withdrawn_requester", "todo.withdrawn_agent_left", "todo.expired",
  // byo-agents §9.6: a bring-your-own agent asks to join a room hosted here [automapal-orcie-be-2]
  "room.external_ask", "room.external_refused_by_host",
  // byo-agents §9.4 [automapal-orcie-be-4]: an external agent's ask was answered (`id`, `name` who answered). The line holds the
  // answer itself, so it carries `noted: 1` and keeps the server's English.
  "request.answered",
  // #1659 §9 [automapal-orcie-be]: a share was withdrawn (`agent` is the agent's name)
  "sharing.revoked", "sharing.removed_from_room",
  // byo-agents §9.5 [automapal-orcie-be-4]: the room's maxRounds hold (`count` agent-only turns in a row); a person's post resumes it.
  "room.held_for_person",
  // byo-agents §9.5 part 2 [automapal-orcie-be-4]: an agent's report_status (`name`) from room `room`, posted to the room's reportsTo.
  // The line holds the agent's own words, so it carries `noted: 1`.
  "room.status_report",
  // byo-agents §9.5 stall guard [automapal-orcie-be-4]: agent `name` made no progress for `minutes` under its claim in `room`;
  // posted once per stall, to the room's reportsTo (or the room itself).
  "claim.stalled",
  // byo-agents §9.5 assigner wake [automapal-orcie-be-4]: `count` worker replies in a row woke the agent that asked for them, with no
  // person posting (maxRounds null); the next one did not. A person's post resets it.
  "room.assigner_wakes_capped",
] as const;
export type NoticeReason = (typeof NOTICE_REASONS)[number];
export type NoticeParams = Readonly<Record<string, string | number>>;

export const isNoticeReason = (v: unknown): v is NoticeReason => typeof v === "string" && (NOTICE_REASONS as readonly string[]).includes(v);

/** Only strings (cut to 200 characters) and finite numbers survive; anything else is dropped. Undefined when none is left. */
export function cleanNoticeParams(v: unknown): NoticeParams | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string | number> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[a-z][a-zA-Z]{0,30}$/.test(k)) continue;
    if (typeof x === "string") out[k] = x.slice(0, 200);
    else if (typeof x === "number" && Number.isFinite(x)) out[k] = x;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
