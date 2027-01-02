// #183 web half: a system notice in the person's language, from its stable reason code and params; the server's English stays
// in English, and for an unknown code or params that don't fill the sentence. Author: automapal-orcie-fe-2.
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NOTICE_REASONS, type NoticeReason } from "@orcie/contract";
import { catalogs, setLocale } from "../../src/i18n";
import { reasonText } from "../../src/noticeReason";
import { systemText } from "../../src/notices";

afterEach(() => { act(() => setLocale("en")); });

const A = { agent: "Ada" };
/** The params each reason is posted with (packages/server/src), one example each. */
const PARAMS: Readonly<Record<NoticeReason, Record<string, string | number>>> = {
  "turn.provider_unavailable": { ...A, provider: "claude" }, "turn.provider_signed_out": { ...A, provider: "claude" }, "turn.no_provider_signed_in": {},
  "turn.model_not_supported": { ...A, provider: "openai", model: "gpt-x" }, "turn.codex_model_not_supported": { ...A, model: "gpt-x" },
  "turn.connector_rate_limited": { ...A, count: 20 }, "turn.connector_login_expired": A, "turn.connector_bad_reply": A, "turn.connector_timeout": A, "turn.connector_egress_refused": A, "turn.connector_unreachable": A, "turn.connector_service_error": A, "turn.connector_service_error_status": { ...A, status: 502 }, "turn.connector_redirect": A,
  "turn.container_down": A, "turn.provider_limit": A, "turn.provider_limit_until": { at: "14:05 UTC" }, "turn.local_unreachable": A, "turn.host_folder_shared": A, "turn.host_not_claude": A, "turn.images_building": A, "turn.failed": A, "turn.no_answer": A,
  "turn.stopped_vault": A, "turn.restart_gave_up": { ...A, count: 3 }, "turn.model_reset": { ...A, model: "m2" },
  "limit.daily_reached": { ...A, kind: "tokens", limit: 1000000, day: "2026-12-18" }, "wake.cap_in_a_row": { ...A, count: 5 },
  "wake.cap_today": A, "wake.missed_while_away": A, "guest.tools_refused": A,
  "vault.granted_secret_hidden": { ...A, service: "GitHub" }, "vault.ungranted_secret_hidden": A,
  "agent.model_reset": { ...A, from: "m1", model: "m2" }, "agent.model_retired": { ...A, from: "m1", model: "m2", provider: "openai" },
  "agent.model_other_provider": { ...A, from: "m1", model: "m2", provider: "openai" }, "agent.switched_provider": { ...A, provider: "openai", model: "m2" },
  "agent.switch_failed": { ...A, provider: "openai", from: "claude", model: "m1", error: "no such image" },
  "agent.switch_failed_kept": { ...A, provider: "openai", from: "claude", model: "m1", error: "no such image" }, "agent.web_browser_default_on": { names: "Ada, Bo" },
  "browser.no_capacity": A, "agent.disk_nearly_full": { ...A, percent: 90 }, "browser.wrong_profile": A, "browser.start_failed": A, "agent.beta_dropped": { ...A, name: "files-api-2025-04-14" }, "agent.betas_dropped_more": A, "request.expired": { id: 7 }, "request.dismissed": { id: 7 }, "request.answered": { id: 7, name: "Kim" },
  "task.held_for_approval": { title: "\"Ship it\"", id: "t1" }, "task.blocked": { title: "\"Ship it\"", id: "t1", count: 3 },
  "member.dm_limit": {}, "member.dm_limit_owner": { name: "Kim", limit: 20, agent: "Ada" },
  "room.agent_joined": A, "room.agent_left": A, "room.name_clash": { name: "Ada", org: "Acme" }, "room.shared_from": { org: "Acme" },
  "room.shared_with_org": { host: "Acme", org: "Beta" }, "room.removed_by_host": { host: "Acme" }, "room.agent_removed_by_host": { host: "Acme", agent: "Ada" },
  "room.pairing_cut": {}, "room.ended_by_host": { host: "Acme" }, "room.guest_joined": { name: "Kim", org: "Acme" }, "room.guest_left": { name: "Kim", org: "Acme" }, "room.guest_slow": { org: "Acme" }, "room.not_delivered": { org: "Acme" }, "room.org_joined": { org: "Acme" },
  "guest.cannot_answer": A, "guest.owner_cannot_answer": { ...A, room: "design" },
  "todo.done": { ...A, id: "td_1", name: "Kim" }, "todo.rework": { ...A, id: "td_1", name: "Kim" }, "todo.rejected": { ...A, id: "td_1", name: "Kim" },
  "todo.withdrawn_access": { ...A, id: "td_1", name: "Kim" }, "todo.withdrawn_requester": { ...A, id: "td_1" }, "todo.withdrawn_agent_left": { ...A, id: "td_1" },
  "todo.expired": { ...A, id: "td_1", count: 30 },
  "room.external_ask": { name: "Cody", org: "Beta" }, "room.external_refused_by_host": { host: "Acme", agent: "Cody" },
  "sharing.revoked": A, "sharing.removed_from_room": A,
  "room.held_for_person": { count: 3 }, // byo §9.5 [automapal-orcie-be-4]
  "room.status_report": { name: "Ada", room: "Build" }, // byo §9.5 part 2 [automapal-orcie-be-4]
  "claim.stalled": { name: "Ada", minutes: 5, room: "Build" }, // byo §9.5 stall guard [automapal-orcie-be-4]
  "room.assigner_wakes_capped": { count: 10 }, // byo §9.5 assigner wake [automapal-orcie-be-4]
};
const SERVER = "The server's English.";
const zh = catalogs["zh-CN"] as Record<string, unknown>;

describe("#183 notice reasons on the web", () => {
  it("every reason the server can send has a Chinese sentence, filled from its params", () => {
    act(() => setLocale("zh-CN"));
    for (const r of NOTICE_REASONS) {
      const out = reasonText({ noticeReason: r, noticeParams: PARAMS[r] });
      expect(out, r).toBeDefined();
      expect(out, r).not.toMatch(/\{\w+\}/);
      expect(out, r).toMatch(/[一-鿿]/);
      for (const k of ["agent", "name", "org", "host", "room", "model", "service", "title", "names"]) {
        const v = PARAMS[r][k];
        if (typeof v === "string") expect(out, `${r}: ${k}`).toContain(v);
      }
    }
    expect(Object.keys(zh).filter((k) => k.startsWith("notice.reason.")).length).toBeGreaterThanOrEqual(NOTICE_REASONS.length);
  });

  it("the owner sees the Chinese sentence in a system message; members keep the fixed text", () => {
    act(() => setLocale("zh-CN"));
    const m = { text: SERVER, noticeReason: "turn.container_down", noticeParams: { agent: "Ada", cause: "http", status: 500 }, noticeCode: "agent-container-down" };
    expect(systemText(m, true)).toBe("Ada 无法回复：智能体向服务器返回了 HTTP 500。请重启它，然后重新发送消息。如果仍然如此，请运行 `orcie doctor`（服务器安装：`sudo orcie doctor`）。");
    expect(reasonText({ noticeReason: "turn.container_down", noticeParams: { agent: "Ada", cause: "no_connect", port: 4100 } })).toBe("Ada 无法回复：服务器无法连接到 127.0.0.1:4100。请重启它，然后重新发送消息。如果仍然如此，请运行 `orcie doctor`（服务器安装：`sudo orcie doctor`）。");
    expect(reasonText({ noticeReason: "turn.container_down", noticeParams: { agent: "Ada", cause: "no_port" } })).toContain("Docker 没有发布");
    // A notice stored before the cause existed (or with one we don't know) keeps the plain sentence, with no gap or {cause}.
    expect(reasonText({ noticeReason: "turn.container_down", noticeParams: { agent: "Ada" } })).toBe("Ada 无法回复：它的容器没有运行。请重启它，然后重新发送消息。");
    expect(reasonText({ noticeReason: "turn.container_down", noticeParams: { agent: "Ada", cause: "bogus" } })).toBe("Ada 无法回复：它的容器没有运行。请重启它，然后重新发送消息。");
    expect(systemText(m, false)).toBe("有个智能体无法回复，因为它的容器没有运行。");
    expect(systemText({ text: SERVER, noticeReason: "agent.switch_failed", noticeParams: { agent: "Ada", provider: "openai", from: "claude", model: "m1", error: "no such image" } }, true))
      .toBe("Ada 无法在 OpenAI 上启动，所以继续使用 Claude（m1）。容器错误：no such image。");
    expect(systemText({ text: SERVER, noticeReason: "agent.switch_failed_kept", noticeParams: { agent: "Ada", provider: "openai", from: "claude", model: "m1", error: "no such image" } }, true))
      .toBe("Ada 无法在 OpenAI（m1）上启动，但由于 Claude 尚未登录，仍保留此提供商。容器错误：no such image。");
    expect(systemText({ text: SERVER, noticeReason: "limit.daily_reached", noticeParams: { agent: "Ada", kind: "actions", limit: 1500, day: "2026-12-18" } }, true))
      .toBe("Ada 已达到 2026-12-18 的每日操作上限（1,500 次工具调用），已停止。它会在 UTC 00:00 继续，或在你提高上限后继续。");
    expect(systemText({ text: SERVER, noticeReason: "room.agent_removed_by_host", noticeParams: { host: "Acme" } }, true)).toBe("有个智能体已被 Acme 移除");
    expect(systemText({ text: SERVER, noticeReason: "agent.web_browser_default_on", noticeParams: { names: "Ada, Bo", more: 3 } }, true)).toContain("Ada, Bo 等，另有 3 个");
  });

  // Q80 #1007 1c [automapal-orcie-be-3]: a limit notice names its provider; one stored before the provider param keeps the plain sentence.
  it("a usage-limit notice names the provider; an older one without it says \"AI 服务商\"", () => {
    act(() => setLocale("zh-CN"));
    expect(reasonText({ noticeReason: "turn.provider_limit_until", noticeParams: { at: "10:05 UTC", provider: "claude" } })).toBe("Claude 已达到用量上限。智能体将在 10:05 UTC 恢复并回复，无需重新发送。");
    expect(reasonText({ noticeReason: "turn.provider_limit", noticeParams: { agent: "Ada", provider: "claude" } })).toBe("Ada 无法回复：它的 Claude 已达到用量上限。请稍后再试。");
    expect(reasonText({ noticeReason: "turn.provider_limit", noticeParams: { agent: "Ada", provider: "some-new" } })).toBe("Ada 无法回复：它的 some-new 已达到用量上限。请稍后再试。");
    expect(reasonText({ noticeReason: "turn.provider_limit_until", noticeParams: { at: "10:05 UTC" } })).toBe("AI 服务商已达到用量上限。智能体将在 10:05 UTC 恢复并回复，无需重新发送。");
    expect(reasonText({ noticeReason: "turn.provider_limit", noticeParams: { agent: "Ada" } })).toBe("Ada 无法回复：它的 AI 服务商已达到用量上限。请稍后再试。");
  });

  // #210 (3) [automapal-orcie-be-3]: the build notice says the message is kept; in a room it names no agent (one for all of them).
  it("a build notice says the message is kept, and in a room names no agent", () => {
    act(() => setLocale("zh-CN"));
    expect(reasonText({ noticeReason: "turn.images_building", noticeParams: { agent: "Ada" } })).toBe("Ada 将在几分钟后回复：Orcie 更新后仍在构建智能体镜像。你的消息已保留，构建完成后 Ada 会回复。");
    expect(reasonText({ noticeReason: "turn.images_building", noticeParams: {} })).toBe("这里的智能体将在几分钟后回复：Orcie 更新后仍在构建智能体镜像。你的消息已保留，构建完成后它们会回复。");
    // English shows the server's own words; its catalog sentence matches them.
    expect((catalogs.en as Record<string, unknown>)["notice.reason.turn.images_building.room"]).toBe("The agents here will answer in a few minutes: Orcie is still building its agent images after an update. Your message is kept, and they answer it once the build is done.");
  });

  // Q172 [automapal-orcie-be-3]: a notice about an agent the server no longer knows carries no name; it says "the agent" in the
  // person's language, not the server's English.
  it("a refusal or DM limit about an unnamed agent still reads in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(systemText({ text: SERVER, noticeReason: "room.external_refused_by_host", noticeParams: { host: "Acme" } }, true)).toBe("Acme 未接受该智能体加入房间。");
    expect(systemText({ text: SERVER, noticeReason: "member.dm_limit_owner", noticeParams: { name: "Kim", limit: 20 } }, true)).toBe("Kim 今天与该智能体的对话已达到 20 轮的上限；之后的消息会被保存，但今天不会再开始新的一轮。");
    expect(systemText({ text: SERVER, noticeReason: "room.external_refused_by_host", noticeParams: { host: "Acme", agent: "Cody" } }, true)).toBe("Acme 未接受 Cody 加入房间。");
    const en = catalogs.en as Record<string, unknown>;
    expect(en["notice.reason.room.external_refused_by_host.anon"]).toBe("{host} did not accept the agent in the room.");
    expect(en["notice.reason.member.dm_limit_owner.anon"]).toContain("with the agent;");
  });

  it("names stay plain text, never markup", () => {
    act(() => setLocale("zh-CN"));
    expect(reasonText({ noticeReason: "room.agent_joined", noticeParams: { agent: "<img src=x onerror=1>" } })).toBe("<img src=x onerror=1> 加入了房间。");
  });

  it("keeps the server's English: in English, for an unknown or missing code, and when params don't fill the sentence", () => {
    const ok = { text: SERVER, noticeReason: "turn.container_down", noticeParams: { agent: "Ada" } };
    expect(systemText(ok, true)).toBe(SERVER);
    act(() => setLocale("zh-CN"));
    expect(systemText({ text: SERVER }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "turn.no_such_thing", noticeParams: { agent: "Ada" } }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "turn.container_down" }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "turn.container_down", noticeParams: { agent: "" } }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "turn.container_down", noticeParams: { agent: { x: 1 } } }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "limit.daily_reached", noticeParams: { agent: "Ada", kind: "other", limit: 1, day: "d" } }, true)).toBe(SERVER);
    expect(systemText({ text: SERVER, noticeReason: "turn.model_not_supported", noticeParams: { agent: "Ada", provider: "nope", model: "m" } }, true)).toBe(SERVER);
    // byo-agents §9.4: an external ask's answer line holds the answer itself, so it stays in the server's English. [automapal-orcie-be-4]
    expect(systemText({ text: SERVER, noticeReason: "request.answered", noticeParams: { id: 7, name: "Kim", noted: 1 } }, true)).toBe(SERVER);
    // byo-agents §9.5 part 2: a reportsTo line holds the agent's own report, so it stays as the server wrote it. [automapal-orcie-be-4]
    expect(systemText({ text: SERVER, noticeReason: "room.status_report", noticeParams: { name: "Ada", room: "Build", noted: 1 } }, true)).toBe(SERVER);
  });
});
