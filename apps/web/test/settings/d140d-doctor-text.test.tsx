// D140d: the doctor rows in the person's language, from the server's code and params (backend-3's slice 2a). English keeps the
// server's own words; an unknown code or bad params keep the English too. Author: automapal-frontend-dev.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DOCTOR_CODES } from "@orcie/contract";
import { parseDoctorChecks, type DoctorCheck } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { doctorWords } from "../../src/doctorText";
import { DoctorSection } from "../../src/Doctor";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const zh = () => act(() => setLocale("zh-CN"));
const row = (x: Partial<DoctorCheck> & Pick<DoctorCheck, "id" | "level">): DoctorCheck => ({ name: "Server name", detail: "server detail", ...x });

/** One row per code, as the server builds it (packages/server/src/domain/doctor.ts on 33051de9). */
const ROWS: Record<(typeof DOCTOR_CODES)[number], DoctorCheck> = {
  "providers.none_signed_in": row({ id: "providers", code: "providers.none_signed_in", level: "fail", fix: "Sign in under Settings → AI providers." }),
  "providers.agents_signed_out": row({ id: "providers", code: "providers.agents_signed_out", level: "fail", params: { providers: ["Claude"], agents: ["echo", "Lead"] } }),
  "providers.ok": row({ id: "providers", code: "providers.ok", level: "ok", params: { providers: ["Claude", "DeepSeek"] } }),
  "agents.start_failed": row({ id: "agents", code: "agents.start_failed", level: "fail", params: { agents: ["echo"] } }),
  "agents.ok": row({ id: "agents", code: "agents.ok", level: "ok", params: { count: 3 } }),
  "agents-localhost.ok": row({ id: "agents-localhost", code: "agents-localhost.ok", level: "ok" }),
  "agents-localhost.problem": row({ id: "agents-localhost", code: "agents-localhost.problem", level: "fail", params: { reachable: ["echo"], failed: [], waiting: ["Lead"] } }),
  "browser-sandbox.off": row({ id: "browser-sandbox", code: "browser-sandbox.off", level: "warn", params: { noBrowser: ["echo"], notStarted: [] } }),
  "disk.free": row({ id: "disk", code: "disk.free", level: "warn", params: { gb: 7.25 } }),
  "agent-disks.ok": row({ id: "agent-disks", code: "agent-disks.ok", level: "ok" }),
  "agent-disks.full": row({ id: "agent-disks", code: "agent-disks.full", level: "warn", params: { agents: ["Ann", "Bo"], percents: ["90", "87"], percent: 90 } }),
  "server-log.big": row({ id: "server-log", code: "server-log.big", level: "warn", params: { mb: 1200 } }),
  "lan-https.ok": row({ id: "lan-https", code: "lan-https.ok", level: "ok", params: { days: 40 } }),
  "lan-https.queued": row({ id: "lan-https", code: "lan-https.queued", level: "warn", params: { readyBy: 1_800_000_000 } }),
  "lan-https.waiting": row({ id: "lan-https", code: "lan-https.waiting", level: "warn", params: { state: ["ordering"] } }),
  "lan-https.problem": row({ id: "lan-https", code: "lan-https.problem", level: "warn", params: { error: ["http_404"] } }),
  "lan-https.not_linked": row({ id: "lan-https", code: "lan-https.not_linked", level: "warn" }),
  "lan-https.no_lan_interface": row({ id: "lan-https", code: "lan-https.no_lan_interface", level: "warn" }),
  "vm.ok": row({ id: "vm", code: "vm.ok", level: "ok", params: { cpus: 4, memGiB: 8, diskGiB: 60, diskFreeGiB: 40, memUsedGiB: 3.2 } }),
  "vm.warnings": row({ id: "vm", code: "vm.warnings", level: "warn", params: { cpus: 4, memGiB: 8, diskGiB: 60, diskFreeGiB: 9, warnings: ["low_disk", "overcommit"] } }),
  "vm.restarting": row({ id: "vm", code: "vm.restarting", level: "warn" }),
  "vm.resize_failed": row({ id: "vm", code: "vm.resize_failed", level: "fail", params: { error: ["Orcie's engine didn't stop"] } }),
  "vm.unreadable": row({ id: "vm", code: "vm.unreadable", level: "warn" }),
};

describe("D140d doctor rows in Chinese", () => {
  it("every contract code has a Chinese sentence, and a fix when the row isn't ok", () => {
    zh();
    for (const code of DOCTOR_CODES) {
      const w = doctorWords(ROWS[code]);
      expect(w.detail, code).not.toBe("server detail");
      expect(w.name, code).not.toBe("Server name");
      expect(w.name + w.detail, code).toMatch(/\p{Script=Han}|MB|Claude/u);
      if (ROWS[code].level !== "ok") expect(w.fix, code).toMatch(/\p{Script=Han}/u);
    }
  });
  it("the exact sentences, with names and numbers in place", () => {
    zh();
    expect(doctorWords(ROWS["providers.agents_signed_out"])).toEqual({ name: "AI 服务商", detail: "Claude 未登录，所以 echo和Lead 无法回复", fix: "请在“设置 → AI 服务商”中登录。" });
    expect(doctorWords(ROWS["agents.ok"]).detail).toBe("3 个智能体，都没有卡住");
    expect(doctorWords(ROWS["agents-localhost.problem"]).detail).toBe("设置主机屏蔽后，echo 仍能访问这台电脑，所以不会启动；正在等待主机屏蔽：Lead");
    expect(doctorWords(ROWS["agents-localhost.problem"]).fix).toContain("Docker Desktop");
    expect(doctorWords(ROWS["disk.free"]).detail).toBe("数据文件夹还有 7.3 GB 可用空间");
    expect(doctorWords({ ...ROWS["disk.free"], level: "ok", params: { gb: 50 } }).fix).toBeUndefined();
    expect(doctorWords(ROWS["agents.start_failed"]).fix).toBe("请重启这个智能体。如果仍然无法启动，请查看 `orcie logs`（服务器安装：`sudo orcie logs`）。");
  });
  it("#193 the Docker VM row: size and use, each warning with the first one's fix, and an unknown warning keeps the English", () => {
    zh();
    expect(doctorWords(ROWS["vm.ok"]).detail).toBe("4 个 CPU，8 GB 内存（已用 3.2 GB），60 GB 磁盘（可用 40.0 GB）");
    expect(doctorWords({ ...ROWS["vm.ok"], params: { cpus: 4, memGiB: 8, diskGiB: 60, diskFreeGiB: 40 } }).detail).toBe("4 个 CPU，8 GB 内存，60 GB 磁盘（可用 40.0 GB）");
    expect(doctorWords(ROWS["vm.warnings"])).toEqual({ name: "Docker 虚拟机", detail: "4 个 CPU，8 GB 内存，60 GB 磁盘（可用 9.0 GB）；Docker 的磁盘快满了；所有智能体加起来可能用掉比虚拟机更多的内存",
      fix: "请在“设置 → Docker 虚拟机”中给它更多磁盘，或删除不再使用的镜像和容器。" });
    expect(doctorWords({ ...ROWS["vm.warnings"], params: { ...ROWS["vm.warnings"].params, warnings: ["mem_near_vm"] } }).fix).toContain("更多内存");
    expect(doctorWords({ ...ROWS["vm.warnings"], params: { ...ROWS["vm.warnings"].params, warnings: ["something_new"] } }).detail).toBe("server detail");
    // #641: the other VMs follow the size, and when the Mac is short of memory the fix names their stop commands.
    const others = { others: ["colima", "colima-dev"], othersMemGiB: ["32.0", "8.0"], othersStop: ["colima stop", "colima stop dev"] };
    expect(doctorWords({ ...ROWS["vm.ok"], params: { ...ROWS["vm.ok"].params, ...others } }).detail).toBe(
      "4 个 CPU，8 GB 内存（已用 3.2 GB），60 GB 磁盘（可用 40.0 GB）；正在运行的其他虚拟机：colima（32.0 GB，用 `colima stop` 停止）和colima-dev（8.0 GB，用 `colima stop dev` 停止）");
    const tight = doctorWords({ ...ROWS["vm.warnings"], params: { ...ROWS["vm.warnings"].params, ...others, warnings: ["host_mem_tight"] } });
    expect(tight.detail).toContain("；正在运行的其他虚拟机：colima（32.0 GB");
    expect(tight.detail).toMatch(/；这台虚拟机和其他虚拟机加起来要用超过 75% 的 Mac 内存$/);
    expect(tight.fix).toBe("请停掉现在不需要的虚拟机（`colima stop`和`colima stop dev`），或在“设置 → Docker 虚拟机”中给 Orcie 的虚拟机更少内存。");
    expect(doctorWords({ ...ROWS["vm.ok"], params: { ...ROWS["vm.ok"].params, ...others, othersStop: ["colima stop"] } }).detail).toBe("server detail");
    // #1470: each agent past the line with its percent; percents that don't match the names keep the English.
    expect(doctorWords(ROWS["agent-disks.full"])).toEqual({ name: "智能体磁盘", detail: "使用超过 85%：Ann（90%）和Bo（87%）", fix: "Orcie 已删除缓存和构建输出；请让该智能体删除不再需要的文件，或在它的“资源”中给它更大的磁盘。" });
    expect(doctorWords({ ...ROWS["agent-disks.full"], params: { agents: ["Ann"], percents: [] } }).detail).toBe("server detail");
    expect(doctorWords(ROWS["vm.resize_failed"]).detail).toBe("上次调整大小没有完成（Orcie's engine didn't stop）");
  });
  it("Q174 (#181) [automapal-orcie-be]: home-network HTTPS names the end date, the queued time and the wait", () => {
    zh();
    expect(doctorWords({ ...ROWS["lan-https.ok"], params: { days: 40, until: ["2027-02-11"] } }).detail).toBe("正在提供服务，证书有效期至 2027年2月11日（还剩 40 天）");
    expect(doctorWords({ ...ROWS["lan-https.ok"], params: { days: 40, until: ["nonsense"] } }).detail).toBe("正在提供服务，证书还可使用 40 天");
    expect(doctorWords(ROWS["lan-https.queued"]).detail).toMatch(/^证书正在排队，预计 2027年1月15日 \S+ 就绪（每周有数量限制）/);
    expect(doctorWords({ ...ROWS["lan-https.queued"], params: {} }).detail).toBe("证书正在排队（每周有数量限制）；同时可以使用普通 http 链接");
    expect(doctorWords(ROWS["lan-https.waiting"]).detail).toBe("证书正在申请中；同时可以使用普通 http 链接");
    expect(doctorWords({ ...ROWS["lan-https.waiting"], params: { state: ["renewing"] } }).detail).toBe("证书正在续期；同时可以使用普通 http 链接");
    expect(doctorWords({ ...ROWS["lan-https.waiting"], params: { state: ["waiting"], error: ["rate_limited"] } }).detail).toBe("证书稍后会重新申请（rate_limited）；同时可以使用普通 http 链接");
    expect(doctorWords({ ...ROWS["lan-https.waiting"], params: { state: ["waiting"] } }).detail).toBe("证书正在办理中；同时可以使用普通 http 链接");
  });
  it("each row's exact Chinese name", () => {
    zh();
    const want: Record<string, string> = { providers: "AI 服务商", agents: "智能体", "agents-localhost": "智能体与本机", "browser-sandbox": "浏览器沙箱", disk: "磁盘", "lan-https": "家庭网络 HTTPS", "server-log": "服务器日志", vm: "Docker 虚拟机", "agent-disks": "智能体磁盘" };
    for (const code of DOCTOR_CODES) expect(doctorWords(ROWS[code]).name, code).toBe(want[ROWS[code].id]);
  });
  it("every code with params falls back to the server's words when they are missing", () => {
    zh();
    // lan-https ok/queued/waiting say the same words without their params (the days or time are extras); problem needs the error code.
    const needsParams = DOCTOR_CODES.filter((c) => ROWS[c].params !== undefined && !["lan-https.ok", "lan-https.queued", "lan-https.waiting"].includes(c));
    expect(needsParams.length).toBe(13);
    for (const code of needsParams) {
      const w = doctorWords({ ...ROWS[code], params: {}, fix: "server fix" });
      expect(w, code).toEqual({ name: "Server name", detail: "server detail", fix: "server fix" });
    }
    // Lists present but empty count as missing too.
    expect(doctorWords({ ...ROWS["providers.agents_signed_out"], params: { providers: ["Claude"], agents: [] } }).detail).toBe("server detail");
    expect(doctorWords({ ...ROWS["agents-localhost.problem"], params: { reachable: [], failed: [], waiting: [] } }).detail).toBe("server detail");
  });
  it("English, an unknown code, no code or params that don't fit keep the server's words", () => {
    const en = doctorWords(ROWS["agents.ok"]);
    expect(en).toEqual({ name: "Server name", detail: "server detail", fix: undefined });
    zh();
    const keep = { name: "Server name", detail: "server detail", fix: "server fix" };
    expect(doctorWords(row({ id: "setup", level: "fail", fix: "server fix" }))).toEqual(keep);
    expect(doctorWords(row({ id: "x", code: "x.new", level: "fail", fix: "server fix" }))).toEqual(keep);
    expect(doctorWords(row({ id: "agents", code: "agents.start_failed", level: "fail", fix: "server fix", params: {} }))).toEqual(keep);
  });
  it("the parser keeps code and only names or numbers in params", () => {
    const [c] = parseDoctorChecks([{ id: "disk", name: "Disk", level: "warn", detail: "d", code: "disk.free", params: { gb: 3, bad: "<b>x</b>", list: ["a", 1], ok: ["a"], inf: Infinity } }]);
    expect(c!.code).toBe("disk.free");
    expect(c!.params).toEqual({ gb: 3, ok: ["a"] });
  });
  it("Settings → System shows the rows in Chinese", async () => {
    zh();
    const api = { doctor: async () => [ROWS["providers.none_signed_in"], ROWS["agents.ok"]], restartAgent: async () => undefined };
    render(<DoctorSection api={api as never} onSignedOut={() => undefined} />);
    expect((await screen.findAllByTestId("doctor-detail"))[0]).toHaveTextContent("没有登录任何 AI 服务商，所以没有智能体能回复");
    expect(screen.getByTestId("doctor-fix")).toHaveTextContent("请在“设置 → AI 服务商”中登录。");
  });
});
