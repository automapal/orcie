// #189 (D140): the new-device notice sentences and the elapsed clock in 简体中文, with the English unchanged. [automapal-orcie-fe-4]
import { afterEach, describe, expect, it } from "vitest";
import { unusualDeviceText } from "../../src/account";
import { clock, span } from "../../src/elapsed";
import { setLocale } from "../../src/i18n";

afterEach(() => setLocale("en"));
const d = "Safari";

describe("#189 new-device sentences", () => {
  it("zh-CN: each action has its own sentence, with names as sent", () => {
    setLocale("zh-CN");
    expect(unusualDeviceText({ action: "room_granted", room: "Ops", person: "Ada", device: d })).toBe("有人从一台新设备（Safari）把 Ops 的访问权限给了 Ada。");
    expect(unusualDeviceText({ action: "vault_used", device: d })).toBe("有人从一台新设备（Safari）打开了密码库。");
    expect(unusualDeviceText({ action: "name_claimed", name: "ann", device: d })).toBe("有人从一台新设备（Safari）认领了名称 ann。");
    expect(unusualDeviceText({ action: "cloud_unlinked", device: d })).toBe("有人从一台新设备（Safari）解除了这个 Orcie 与 Automapal 账户的关联。");
  });
  it("zh-CN: a missing room or person, or an unknown action, falls back; a missing device reads 未知设备", () => {
    setLocale("zh-CN");
    expect(unusualDeviceText({ action: "room_granted", room: "Ops", device: d })).toBe("有人从一台新设备（Safari）做了敏感操作。");
    expect(unusualDeviceText({ action: "nope", device: "" })).toBe("有人从一台新设备（未知设备）做了敏感操作。");
  });
  it("a name with a {slot} in it stays as typed", () => {
    expect(unusualDeviceText({ action: "room_shared", room: "{device} x", device: d })).toBe("{device} x was made shareable from a new device (Safari).");
  });
});

describe("#189 elapsed clock", () => {
  it("English: unchanged", () => {
    expect([clock(8_000), clock(65_000), clock(3_720_000), span(720_000)]).toEqual(["8s", "1m 05s", "1h 02m", "12m"]);
  });
  it("zh-CN: Chinese units", () => {
    setLocale("zh-CN");
    expect([clock(8_000), clock(65_000), clock(3_720_000), span(720_000), clock(-1)]).toEqual(["8秒", "1分05秒", "1小时02分", "12分钟", ""]);
  });
});
