// [automapal-orcie-be]
import { describe, expect, it } from "vitest";
import { isNetHost, manifestPorts, validateManifest } from "../src/manifest.js";
import { goodManifest } from "./tarfix.js";

const codes = (m: unknown, api?: string): string[] => {
  const r = validateManifest(m, api ? { api } : {});
  return r.ok ? [] : r.problems.map((p) => `${p.path}:${p.code}`);
};

describe("validateManifest", () => {
  it("accepts a full manifest and defaults hook bodies", () => {
    const m = goodManifest({ ports: { signin: [{ id: "sso", label: "Acme SSO" }], hooks: [{ path: "events" }, { path: "b", maxBody: 1024 }] }, people: ["link"] });
    const r = validateManifest(m);
    expect(r.ok).toBe(true);
    if (r.ok) expect(manifestPorts(r.manifest).hooks).toEqual([{ path: "events", maxBody: 65536 }, { path: "b", maxBody: 1024 }]);
  });

  it("accepts a manifest without secrets or people", () => {
    const { secrets: _s, ...m } = goodManifest();
    expect(codes(m)).toEqual([]);
  });

  it("reports every problem at once", () => {
    expect(codes(goodManifest({ id: "Bad", version: "1.0", runtime: "node18", extra: 1 }))).toEqual(
      expect.arrayContaining(["extra:unknown_field", "id:id_invalid", "version:version_invalid", "runtime:runtime_invalid"]),
    );
  });

  it.each(["a", "-ab", "ab-", "a--b", "1ab", "aB", "a_b", "a".repeat(33)])("refuses the id %j", (id) => {
    expect(codes(goodManifest({ id }))).toContain("id:id_invalid");
  });
  it.each(["ab", "a1", "a-b-c", "a".repeat(32)])("accepts the id %j", (id) => {
    expect(codes(goodManifest({ id, ports: { signin: [{ id: "x", label: "X" }] } }))).toEqual([]);
  });

  it("refuses notify ids with -- or edge -, and channel ids over 32 characters", () => {
    expect(codes(goodManifest({ ports: { notify: [{ id: "a--b", label: "x" }] } }))).toContain("ports.notify[0].id:port_id_invalid");
    expect(codes(goodManifest({ ports: { notify: [{ id: "-a", label: "x" }] } }))).toContain("ports.notify[0].id:port_id_invalid");
    // "acme-chat--" is 11 characters, so 21 is the longest notify id.
    expect(codes(goodManifest({ ports: { notify: [{ id: "a".repeat(21), label: "x" }] } }))).toEqual([]);
    expect(codes(goodManifest({ ports: { notify: [{ id: "a".repeat(22), label: "x" }] } }))).toContain("ports.notify[0].id:channel_id_too_long");
  });

  it("refuses duplicate ports, bad hook paths and body sizes, and no ports at all", () => {
    expect(codes(goodManifest({ ports: { notify: [{ id: "dm", label: "a" }, { id: "dm", label: "b" }] } }))).toContain("ports.notify[1].id:duplicate");
    expect(codes(goodManifest({ ports: { hooks: [{ path: "a/b" }] } }))).toContain("ports.hooks[0].path:hook_path_invalid");
    expect(codes(goodManifest({ ports: { hooks: [{ path: "a", maxBody: 1024 * 1024 + 1 }] } }))).toContain("ports.hooks[0].maxBody:max_body_invalid");
    expect(codes(goodManifest({ ports: { hooks: [{ path: "a", maxBody: 1.5 }] } }))).toContain("ports.hooks[0].maxBody:max_body_invalid");
    expect(codes(goodManifest({ ports: {} }))).toContain("ports:no_ports");
    expect(codes(goodManifest({ ports: { email: [] } }))).toContain("ports.email:unknown_field");
    expect(codes(goodManifest({ ports: { signin: [{ id: "a", label: "A", link: true }] } }))).toContain("ports.signin[0].link:unknown_field");
    expect(codes(goodManifest({ ports: { notify: [{ id: "a", label: "A", link: "yes" }] } }))).toContain("ports.notify[0].link:not_boolean");
  });

  it("refuses net entries that aren't exact DNS names", () => {
    for (const h of ["*.acme.example", "https://acme.example", "acme.example:443", "10.0.0.1", "localhost", "Acme.example", "acme.example.", "a..b", "-a.example"]) {
      expect(isNetHost(h), h).toBe(false);
    }
    expect(isNetHost("api.acme.example")).toBe(true);
    expect(codes(goodManifest({ net: ["api.acme.example", "api.acme.example"] }))).toContain("net[1]:duplicate");
    expect(codes(goodManifest({ net: undefined, secrets: [] }))).toContain("net:not_list");
  });

  it("needs each secret's hosts to be in net", () => {
    expect(codes(goodManifest({ secrets: [{ name: "T", label: "t", hosts: ["other.example"] }] }))).toContain("secrets[0].hosts[0]:host_not_in_net");
    expect(codes(goodManifest({ secrets: [{ name: "T", label: "t", hosts: [] }] }))).toContain("secrets[0].hosts:required");
    expect(codes(goodManifest({ secrets: [{ name: "token", label: "t", hosts: ["api.acme.example"] }] }))).toContain("secrets[0].name:secret_name_invalid");
    expect(codes(goodManifest({ secrets: [{ name: "T", label: "t", hosts: ["api.acme.example"], value: "x" }] }))).toContain("secrets[0].value:unknown_field");
  });

  // #1440 slice 3b [automapal-orcie-be]: an owner-set URL slot (plugin-host.md §2 "Owner-set URL slots").
  it("accepts a URL slot: url exactly true, no hosts, at most 4 of them", () => {
    const url = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `HOOK_${i}`, label: `Hook ${i}`, url: true }));
    expect(codes(goodManifest({ secrets: [{ name: "WEBHOOK_URL", label: "Webhook URL", url: true }] }))).toEqual([]);
    expect(codes(goodManifest({ secrets: [...url(4), { name: "T", label: "t", hosts: ["api.acme.example"] }] }))).toEqual([]);
    expect(codes(goodManifest({ secrets: url(5) }))).toContain("secrets[4].url:too_many_url_slots");
    expect(codes(goodManifest({ secrets: [{ name: "W", label: "w", url: true, hosts: ["api.acme.example"] }] }))).toContain("secrets[0].hosts:hosts_with_url");
    for (const v of [false, "true", 1, null]) expect(codes(goodManifest({ secrets: [{ name: "W", label: "w", url: v }] })), String(v)).toContain("secrets[0].url:url_invalid");
    expect(codes(goodManifest({ secrets: [{ name: "W", label: "w" }] }))).toContain("secrets[0].hosts:not_list");
  });

  it("checks people, entry and text fields", () => {
    expect(codes(goodManifest({ people: ["read"] }))).toContain("people[0]:people_invalid");
    for (const entry of ["/main.js", "../main.js", "./main.js", "main.ts", "a//b.js"]) expect(codes(goodManifest({ entry })), entry).toContain("entry:entry_invalid");
    expect(codes(goodManifest({ name: "x\u202egpj.exe" }))).toContain("name:unsafe_text");
    for (const ch of ["\u200e", "\u200f", "\u061c", "\u200b", "\u200c", "\u200d", "\ufeff"]) {
      expect(codes(goodManifest({ name: `Fei${ch}shu` }))).toContain("name:unsafe_text");
    }
    expect(codes(goodManifest({ name: " " }))).toContain("name:required");
    expect(codes(goodManifest({ name: "n".repeat(65) }))).toContain("name:too_long");
  });

  it("checks orcieApi against the host's API", () => {
    expect(codes(goodManifest({ orcieApi: ">=1" }))).toContain("orcieApi:api_invalid");
    expect(codes(goodManifest({ orcieApi: "^2" }))).toContain("orcieApi:api_unsupported");
    expect(codes(goodManifest({ orcieApi: "^1.1" }))).toContain("orcieApi:api_unsupported");
    expect(codes(goodManifest({ orcieApi: "^1.1" }), "1.2.0")).toEqual([]);
  });

  it("refuses non-objects", () => {
    expect(codes([])).toEqual([":not_object"]);
    expect(codes(null)).toEqual([":not_object"]);
  });
});
