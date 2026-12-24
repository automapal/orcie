// Windows audit N7: opening a link in the browser on every OS, without a shell, and only for http(s).
import { describe, it, expect } from "vitest";
import { openUrlCommand } from "../../src/adapters/platform.js";

const W = { SystemRoot: "C:\\Windows" };
const url = "https://auth.example.test/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fcb&state=a^b";

describe("openUrlCommand (N7)", () => {
  it("macOS open, Linux xdg-open, Windows rundll32 url.dll (never cmd.exe's start)", () => {
    expect(openUrlCommand(url, "darwin")).toEqual({ cmd: "open", args: [url] });
    expect(openUrlCommand(url, "linux")).toEqual({ cmd: "xdg-open", args: [url] });
    expect(openUrlCommand(url, "win32", { SystemRoot: "C:\\Windows" })).toEqual({ cmd: "C:\\Windows\\System32\\rundll32.exe", args: ["url.dll,FileProtocolHandler", url] });
  });
  it("Windows: rundll32 only from %SystemRoot%\\System32; no absolute SystemRoot, no opening", () => {
    expect(openUrlCommand(url, "win32", {})).toBeUndefined();
    expect(openUrlCommand(url, "win32", { SystemRoot: "Windows" })).toBeUndefined();
  });
  it("only http and https", () => {
    for (const bad of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:", "-a Calculator", "not a url", ""]) {
      expect(openUrlCommand(bad, "win32", W)).toBeUndefined();
    }
    expect(openUrlCommand("http://127.0.0.1:8080/signin?t=1", "win32", W)?.args[1]).toBe("http://127.0.0.1:8080/signin?t=1");
  });
  it("spaces and quotes are encoded, never passed raw", () => {
    const o = openUrlCommand('https://x.test/a b"c', "win32", W);
    expect(o?.args[1]).toBe("https://x.test/a%20b%22c");
  });
});
