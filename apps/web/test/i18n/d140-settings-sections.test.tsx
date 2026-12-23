// D140: the Settings sections (Agents, Safety, Connections, Export and import, Docker VM, update) in Simplified Chinese, and
// their exported text constants following the language. Author: automapal-frontend-dev.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { setLocale } from "../../src/i18n";
import { ApiError, type Api } from "../../src/api";
import type { VmStatus } from "../../src/contract";
import { AgentsSudoSection } from "../../src/AgentsSudoSection";
import { SAFETY_TEXT, SafetySection } from "../../src/SafetySection";
import { SHARED_NAME_TEXT, SharedNameSection } from "../../src/SharedNameSection";
import { LAN_TEXT, LanSection } from "../../src/LanSection";
import { TAILSCALE_TEXT, TailscaleSection } from "../../src/TailscaleSection";
import { UpdateNotice, updateText } from "../../src/UpdateNotice";
import { CLOUD_TEXT, CloudSection, LINK_TEXT, certText } from "../../src/CloudSection";
import { PAIRING_TEXT, PairingSection, SPOILED_TEXT, pairingErrorText, routeLine } from "../../src/Pairing";
import { ExportImportSection } from "../../src/ExportImportSection";
import { EXPORT_TEXT, IMPORT_TEXT, WARNING_TEXT, bytesText, raisedText } from "../../src/exportImport";
import { VmSection } from "../../src/VmSection";
import { HOST_TEXT, HostAgentsSection } from "../../src/HostAgentsSection";
import { LAN_REFUSAL_TEXT, NEEDS_ENCRYPTED_TEXT, forbiddenText } from "../../src/notEncrypted";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const zh = () => act(() => setLocale("zh-CN"));
const noop = () => undefined;

describe("D140 Settings sections: the text constants follow the language", () => {
  it("reads English, then Chinese, from the same constants", () => {
    expect(SAFETY_TEXT.on).toBe("Relaxed mode is on. Your agents work with fewer guards.");
    expect(LAN_TEXT.dropped(1)).toBe("1 request from outside the home network was refused.");
    expect(TAILSCALE_TEXT.off).toBe("Off. To reach Orcie from your own devices over Tailscale, run orcie public tailscale on (on a server install: sudo orcie public tailscale on) on this computer.");
    expect(LAN_REFUSAL_TEXT.needs_encrypted_connection).toBe(NEEDS_ENCRYPTED_TEXT);
    zh();
    expect(SAFETY_TEXT.on).toBe("宽松模式已开启。你的智能体在更少的防护下工作。");
    expect(SHARED_NAME_TEXT.tooLong).toBe("请使用不超过 60 个字符。");
    expect(LAN_TEXT.dropped(1234)).toBe("已拒绝 1,234 个来自家庭网络之外的请求。");
    expect(LAN_TEXT.how).toContain("orcie lan off"); // the command stays as written
    expect(TAILSCALE_TEXT.how).toContain("orcie public tailscale link");
    expect(updateText("0.2.0")).toBe("Orcie 0.2.0 已发布。");
    expect(CLOUD_TEXT.link).toBe("登录以链接这个 Orcie");
    expect(LINK_TEXT).toBe("Sign in to link this Orcie"); // the fixed English (D137: Google or email)
    expect(certText({ state: "waiting", error: "rate_limited", retryAt: "2026-12-20T00:00:00.000Z" })).toBe("本周证书申请繁忙；这个 Orcie 会在 2026年12月20日 前获得证书。");
    expect(PAIRING_TEXT.spoiled).not.toBe(SPOILED_TEXT);
    expect(pairingErrorText(new ApiError(400, "code_expired"))).toBe("这个配对码已过期。请索取新的配对码。");
    expect(routeLine({ via: "direct" } as never)).toBe("直连");
    expect(EXPORT_TEXT.failure.disk_full).toBe("这里没有足够的磁盘空间写入文件。");
    expect(IMPORT_TEXT.generic).toBe("没有成功，请再试一次。");
    expect(WARNING_TEXT.vault).toBe("其中包含密码库密码，它们会被添加到这个 Orcie 的密码库。");
    expect(raisedText({ sudo: true, vaultGrants: 2, diskGb: 40 })).toEqual({ first: ["sudo", "2 个密码库密码"], rest: ["40 GB 磁盘"] });
    expect(bytesText(12)).toBe("12 字节");
    expect(LAN_REFUSAL_TEXT.lan_owner_only).toBe("只有所有者可以通过家庭网络使用 Orcie。");
    expect(forbiddenText(new ApiError(403, "nope"))).toBe("你没有权限这样做。");
  });
});

describe("D140 Settings sections in Chinese", () => {
  it("Agents: the lead, the state and the switch's name", async () => {
    zh();
    const agent = { id: "a1", name: "coder", kind: "container", sudo: false } as AgentView;
    const api = { agents: vi.fn(async () => [agent]), setAgentSudo: vi.fn(), vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={noop} vault />);
    expect(await screen.findByRole("switch", { name: "coder 在自己容器里的 sudo 权限" })).toBeInTheDocument();
    expect(screen.getByTestId("sudo-state-coder").textContent).toBe("无 sudo");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("智能体");
  });

  it("Safety: the state, the switch's words and the confirm", async () => {
    zh();
    const api = { safety: vi.fn(async () => ({ relaxed: false })), setSafety: vi.fn(), hostAgents: vi.fn(async () => undefined) } as unknown as Api;
    render(<SafetySection api={api} onSignedOut={noop} />);
    expect(await screen.findByTestId("safety-state")).toHaveTextContent("关闭");
    expect(screen.getByText("宽松模式（更少防护）")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("safety-relaxed"));
    expect(screen.getByTestId("safety-confirm-yes")).toHaveTextContent("开启宽松模式");
  });

  it("Host agents: the label, the state, the confirm and the 2FA refusal", async () => {
    expect(HOST_TEXT.label).toBe("Agents on this Mac (no container)");
    zh();
    expect(HOST_TEXT.label).toBe("在这台 Mac 上运行的智能体（无容器）");
    const api = { hostAgents: vi.fn(async () => ({ on: false })), setHostAgents: vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); }) } as unknown as Api;
    render(<HostAgentsSection api={api} onSignedOut={noop} />);
    expect(await screen.findByTestId("host-agents-state")).toHaveTextContent("关闭");
    expect(screen.getByText(/默认关闭。每个本机智能体/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("host-agents-switch"));
    expect(screen.getByTestId("host-agents-confirm-yes")).toHaveTextContent("开启本机智能体");
    expect(screen.getByTestId("host-agents-confirm-no")).toHaveTextContent("取消");
    await act(async () => { fireEvent.click(screen.getByTestId("host-agents-confirm-yes")); });
    expect(screen.getByTestId("host-agents-note")).toHaveTextContent("开启本机智能体需要先设置并通过双重验证");
  });
  it("Host agents on Windows: the isolation note in Chinese", async () => {
    zh();
    const api = { hostAgents: vi.fn(async () => ({ on: false, unavailable: true, platform: "win32" })), setHostAgents: vi.fn() } as unknown as Api;
    render(<HostAgentsSection api={api} onSignedOut={noop} />);
    expect(await screen.findByTestId("host-agents-unavailable")).toHaveTextContent("本机智能体需要 macOS 或 Linux");
    expect(screen.getByTestId("windows-isolation")).toHaveTextContent("AppArmor");
    expect(screen.getByText("在这台电脑上运行的智能体（无容器）")).toBeInTheDocument();
  });
  it("Shared name, home network and Tailscale", async () => {
    zh();
    const api = {
      sharedName: vi.fn(async () => ""), setSharedName: vi.fn(),
      lan: vi.fn(async () => ({ on: true, port: 7900, addresses: ["http://192.168.1.5:7900"], names: [], skipped: [], dropped: 0 })),
      tailscale: vi.fn(async () => ({ on: false })),
    } as unknown as Api;
    render(<><SharedNameSection api={api} onSignedOut={noop} /><LanSection api={api} onSignedOut={noop} /><TailscaleSection api={api} onSignedOut={noop} /></>);
    expect(await screen.findByTestId("shared-name-save")).toHaveTextContent("保存");
    expect(screen.getByTestId("shared-name-input")).toHaveAttribute("placeholder", "你自己的名字");
    expect(await screen.findByTestId("lan-on")).toHaveTextContent("开启，端口 7900。你家庭网络中的设备可以通过以下地址打开 Orcie：");
    expect(screen.getByTestId("lan-how")).toHaveTextContent("未加密。要关闭，请在这台电脑上运行 orcie lan off（服务器安装：sudo orcie lan off）。");
    expect(await screen.findByTestId("tailscale-off")).toHaveTextContent("关闭。要通过 Tailscale 从你自己的设备访问 Orcie，请在这台电脑上运行 orcie public tailscale on（服务器安装：sudo orcie public tailscale on）。");
    expect(screen.getByRole("heading", { name: "家庭网络" })).toBeInTheDocument();
  });

  it("the update notice keeps the command as written", async () => {
    zh();
    render(<UpdateNotice api={{ updateStatus: vi.fn(async () => ({ latest: "0.2.0", command: "orcie update" })) }} onSignedOut={noop} />);
    expect(await screen.findByTestId("update-notice")).toHaveTextContent("Orcie 0.2.0 已发布。 要更新，请在运行 Orcie 的电脑上执行 orcie update。");
    expect(screen.getByTestId("update-notice-command").textContent).toBe("orcie update");
  });

  it("Automapal cloud: not connected yet", async () => {
    zh();
    const api = { cloudStatus: vi.fn(async () => ({ offered: true, registered: false, signInReady: false })), cloudRegister: vi.fn(), cloudClaimName: vi.fn() };
    render(<CloudSection api={api} onSignedOut={noop} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect")).toHaveTextContent("登录以链接这个 Orcie");
    expect(screen.getByTestId("cloud-trust")).toHaveTextContent(CLOUD_TEXT.relayTrust);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Automapal 云");
  });

  it("Other Orcies: the empty list and the code buttons", async () => {
    zh();
    const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: [], codes: [] })) } as unknown as Api;
    render(<PairingSection api={api} onSignedOut={noop} pollMs={0} />);
    expect(await screen.findByTestId("pair-empty")).toHaveTextContent("还没有其他 Orcie。");
    expect(screen.getByTestId("pair-create")).toHaveTextContent("生成配对码");
    fireEvent.click(screen.getByTestId("pair-enter"));
    expect(screen.getByTestId("pair-accept")).toHaveTextContent("连接");
  });

  it("Export and import: the cards and the picker", async () => {
    zh();
    const api = { listener: "local", agents: vi.fn(async () => []), listExports: vi.fn(async () => []) } as unknown as Api;
    render(<ExportImportSection api={api} onSignedOut={noop} />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("导出和导入");
    fireEvent.click(screen.getByTestId("export-open"));
    expect(await screen.findByText("没有可导出的智能体。")).toBeInTheDocument();
    expect(screen.getByTestId("export-start")).toHaveTextContent("导出");
    expect(screen.getByTestId("import-open")).toHaveTextContent("导入…");
  });

  it("Export and import over the home network: says why in Chinese", () => {
    zh();
    render(<ExportImportSection api={{ listener: "lan", agents: vi.fn(async () => []) } as unknown as Api} onSignedOut={noop} />);
    expect(screen.getByTestId("export-needs-encrypted")).toHaveTextContent("无法通过家庭网络地址执行此操作，因为它没有加密。");
  });

  it("Docker VM: facts, steppers and the warning", async () => {
    zh();
    const s: VmStatus = { runtime: "colima", state: "ok", warnings: ["low_disk"], diskFreeGiB: 3, detail: {
      host: { cpus: 10, memGiB: 32 }, vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
      defaults: { cpus: 4, memGiB: 12, diskGiB: 200 }, recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 }, agentsCeiling: { cpus: 12, memGiB: 20 }, alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0 } };
    render(<VmSection api={{ vmStatus: vi.fn(async () => s), vmResize: vi.fn() }} onSignedOut={noop} pollMs={0} />);
    expect(await screen.findByTestId("vm-section")).toHaveTextContent("所有智能体都运行在你 Mac 上的这台虚拟机里。磁盘剩余 3 GB。");
    expect(screen.getByTestId("vm-warning-low-disk")).toHaveTextContent("Docker 磁盘快满了：剩余 3 GB。");
    expect(screen.getByTestId("vm-facts")).toHaveTextContent("10 个 CPU，32 GB 内存");
    expect(screen.getByRole("button", { name: "增加内存" })).toBeInTheDocument();
    expect(screen.getByTestId("vm-resize")).toHaveTextContent("调整大小…");
  });
});
