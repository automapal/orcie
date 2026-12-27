// #402: Audit rows for agent.profile_changed say every field the server can write in words, in English and 简体中文: no raw
// field name, dotted key or "(by HR)"/"(D62 default)" tail in English inside the Chinese text. Author: automapal-orcie-fe-3.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AuditPage, detailParts, detailWords } from "../../src/AuditPage";
import type { Api } from "../../src/api";
import type { AuditEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const K = "agent.profile_changed";
// Each detail exactly as the server's writers record it (server.ts: PATCH /api/agents/:id, HR's org change, the D62 default).
const DETAILS = [
  "fields: org.manager, org.managerPerson",
  "fields: org.manager, org.managerPerson (by HR)",
  "fields: sharedRooms=false, left r_a r_b, skills, startingMemory, org.team",
  "fields: sharedRooms=true, browser=false",
  "web=true, browser=true (D62 default)",
  "fields: org.somethingNew, futureField",
];
const shown = (d: string) => detailParts(K, d).map((p) => p.text).join("");

describe("#402 audit field labels", () => {
  it("English: an org move and every other server field read as words", () => {
    expect(detailWords(K, DETAILS[0]!)).toBe("Changed: manager, person it reports to");
    expect(detailWords(K, DETAILS[1]!)).toBe("Changed: manager, person it reports to (by HR)");
    expect(detailWords(K, DETAILS[2]!)).toBe("Changed: kept out of shared rooms, left 2 shared rooms, skills, starting memory, team");
    expect(detailWords(K, "fields: sharedRooms=false, left r_a")).toBe("Changed: kept out of shared rooms, left 1 shared room");
    expect(detailWords(K, DETAILS[3]!)).toBe("Changed: may join shared rooms, browser off");
    expect(detailWords(K, DETAILS[4]!)).toBe("Changed: web access on, browser on (default setting)");
    expect(detailWords(K, DETAILS[5]!)).toBe("Changed: another setting");
    expect(detailWords(K, "fields: none (by HR)")).toBe("Nothing changed (by HR)");
    for (const d of DETAILS) expect(shown(d)).not.toMatch(/\w\.\w|=|managerPerson|sharedRooms|D62|r_a/);
  });

  it("简体中文: the same rows have no English field names or dotted keys", () => {
    act(() => setLocale("zh-CN"));
    expect(detailWords(K, DETAILS[0]!)).toBe("已更改：上级、汇报给的成员");
    expect(detailWords(K, DETAILS[1]!)).toBe("已更改：上级、汇报给的成员（由 HR 更改）");
    expect(detailWords(K, DETAILS[2]!)).toBe("已更改：不加入共享房间、已离开 2 个共享房间、技能、初始记忆、团队");
    expect(detailWords(K, DETAILS[4]!)).toBe("已更改：网络访问开启、浏览器开启（默认设置）");
    expect(detailWords(K, DETAILS[5]!)).toBe("已更改：其他设置");
    for (const d of DETAILS) expect(shown(d).replace("HR", "")).not.toMatch(/[A-Za-z=.]/);
  });

  it("the Audit page row shows the words, not org.managerPerson", async () => {
    act(() => setLocale("zh-CN"));
    const rows: AuditEntry[] = [{ id: 1, at: "2026-12-04T10:00:00Z", kind: K, agentId: "w1", detail: DETAILS[1]! }];
    render(<AuditPage api={{ audit: async () => rows } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined}
      agentName={() => "Writer"} conversationTitle={() => undefined} />);
    const row = await screen.findByTestId("audit-row");
    expect(row).toHaveTextContent("已更改：上级、汇报给的成员（由 HR 更改）");
    expect(row.textContent).not.toContain("org.");
  });
});
