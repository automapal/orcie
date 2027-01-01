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
    // #1660 slice 5, #1632 [automapal-orcie-be-3]: the host speaks 1.2 (signin.check, then tenant, groups and the sign-in
    // refusal), so "^1.1" and "^1.2" fit and "^1.3" doesn't yet.
    expect(codes(goodManifest({ orcieApi: "^1.1" }))).toEqual([]);
    expect(codes(goodManifest({ orcieApi: "^1.2" }))).toEqual([]);
    expect(codes(goodManifest({ orcieApi: "^1.3" }))).toContain("orcieApi:api_unsupported");
    expect(codes(goodManifest({ orcieApi: "^1.3" }), "1.3.0")).toEqual([]);
  });

  // #1601 slice 1 [automapal-orcie-be-2]: plugin-agent-ports.md §2 and §4.2.
  describe("ports.messages", () => {
    const msg = (messages: unknown, over: Record<string, unknown> = {}) => goodManifest({ ports: { messages }, people: ["link"], ...over });
    it("accepts the design's entry, and counts as a port", () => {
      const m = msg([{ id: "inbox", label: "Chat messages", as: ["self", "member"] }]);
      expect(codes(m)).toEqual([]);
      const r = validateManifest(m);
      if (r.ok) expect(manifestPorts(r.manifest).messages).toEqual([{ id: "inbox", label: "Chat messages", as: ["self", "member"] }]);
      expect(codes(msg([{ id: "inbox", label: "x", as: ["self"] }], { people: undefined }))).toEqual([]);
    });
    it("refuses more than 4, bad or duplicate ids, and labels over 40 or unsafe", () => {
      const e = (id: string) => ({ id, label: id, as: ["self"] });
      expect(codes(msg(["a", "b", "c", "d"].map(e)))).toEqual([]);
      expect(codes(msg(["a", "b", "c", "d", "e"].map(e)))).toContain("ports.messages:too_many");
      expect(codes(msg([e("a--b")]))).toContain("ports.messages[0].id:port_id_invalid");
      expect(codes(msg([e("in"), e("in")]))).toContain("ports.messages[1].id:duplicate");
      expect(codes(msg([{ id: "a", label: "l".repeat(40), as: ["self"] }]))).toEqual([]);
      expect(codes(msg([{ id: "a", label: "l".repeat(41), as: ["self"] }]))).toContain("ports.messages[0].label:too_long");
      expect(codes(msg([{ id: "a", label: "a\u202eb", as: ["self"] }]))).toContain("ports.messages[0].label:unsafe_text");
      expect(codes(msg([{ id: "a", label: "a", as: ["self"], link: true }]))).toContain("ports.messages[0].link:unknown_field");
      expect(codes(msg(["x"]))).toContain("ports.messages[0]:not_object");
    });
    it("needs as to be a non-empty subset of self and member, and member needs people: link", () => {
      for (const as of [[], undefined, "self", ["owner"], ["self", "self"]]) expect(codes(msg([{ id: "a", label: "a", as }])), JSON.stringify(as)).toContain("ports.messages[0].as:as_invalid");
      expect(codes(msg([{ id: "a", label: "a", as: ["member"] }], { people: undefined }))).toContain("ports.messages[0].as:member_needs_link");
      expect(codes(msg([{ id: "a", label: "a", as: ["member"] }]))).toEqual([]);
    });
  });

  // #1662 slice 1 [automapal-orcie-be-3]: d1662-chat-channels.md §2.
  describe("ports.channels", () => {
    const slot = (name: string, over: Record<string, unknown> = {}) => ({ name, label: name, hosts: ["api.acme.example"], ...over });
    const ch = (channels: unknown, hooks: unknown = [{ path: "events" }, { path: "other" }]) => goodManifest({ ports: { hooks, channels } });
    const design = { id: "groups", label: "Chat groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.acme.example"] }] };
    it("accepts the design's entry and returns it from manifestPorts", () => {
      const m = ch([design]);
      expect(codes(m)).toEqual([]);
      const r = validateManifest(m);
      if (r.ok) expect(manifestPorts(r.manifest).channels).toEqual([design]);
      expect(codes(ch([{ id: "groups", label: "Chat groups" }]))).toEqual([]);
    });
    it("counts as a port on its own, and no_ports names channels", () => {
      expect(codes(goodManifest({ ports: { channels: [{ id: "groups", label: "Chat groups" }] } }))).toEqual([]);
      const r = validateManifest(goodManifest({ ports: {} }));
      expect(r.ok ? "" : r.problems.find((p) => p.code === "no_ports")?.message).toContain("channels");
    });
    it("refuses more than 2, bad or duplicate ids, labels over 40 or unsafe, and unknown fields", () => {
      const e = (id: string) => ({ id, label: id });
      expect(codes(ch([e("a"), e("b")]))).toEqual([]);
      expect(codes(ch([e("a"), e("b"), e("c")]))).toContain("ports.channels:too_many");
      for (const id of ["a--b", "-a", "A", "a".repeat(33), 5]) expect(codes(ch([e(id as string)])), String(id)).toContain("ports.channels[0].id:port_id_invalid");
      expect(codes(ch([e("a"), e("a")]))).toContain("ports.channels[1].id:duplicate");
      expect(codes(ch([{ id: "a", label: "l".repeat(40) }]))).toEqual([]);
      expect(codes(ch([{ id: "a", label: "l".repeat(41) }]))).toContain("ports.channels[0].label:too_long");
      expect(codes(ch([{ id: "a", label: "a\u202eb" }]))).toContain("ports.channels[0].label:unsafe_text");
      expect(codes(ch([{ id: "a", label: "" }]))).toContain("ports.channels[0].label:required");
      expect(codes(ch([{ id: "a", label: "a", as: ["self"] }]))).toContain("ports.channels[0].as:unknown_field");
      expect(codes(ch(["x"]))).toContain("ports.channels[0]:not_object");
      expect(codes(ch({}))).toContain("ports.channels:not_list");
    });
    it("needs hook to name a ports.hooks path that no other channel entry uses", () => {
      expect(codes(ch([{ id: "a", label: "a", hook: "events" }, { id: "b", label: "b", hook: "other" }]))).toEqual([]);
      expect(codes(ch([{ id: "a", label: "a", hook: "nope" }]))).toContain("ports.channels[0].hook:hook_unknown");
      expect(codes(ch([{ id: "a", label: "a", hook: 5 }]))).toContain("ports.channels[0].hook:hook_unknown");
      expect(codes(goodManifest({ ports: { channels: [{ id: "a", label: "a", hook: "events" }] } }))).toContain("ports.channels[0].hook:hook_unknown");
      expect(codes(ch([{ id: "a", label: "a", hook: "events" }, { id: "b", label: "b", hook: "events" }]))).toContain("ports.channels[1].hook:duplicate");
    });
    it("checks secrets like top-level host slots: at most 4, hosts in net, no URL slots", () => {
      const s = (secrets: unknown) => ch([{ id: "a", label: "a", secrets }]);
      expect(codes(s(["A", "B", "C", "D"].map((n) => slot(n))))).toEqual([]);
      expect(codes(s(["A", "B", "C", "D", "E"].map((n) => slot(n))))).toContain("ports.channels[0].secrets:too_many");
      expect(codes(s([slot("A", { hosts: ["other.example"] })]))).toContain("ports.channels[0].secrets[0].hosts[0]:host_not_in_net");
      expect(codes(s([slot("A", { hosts: [] })]))).toContain("ports.channels[0].secrets[0].hosts:required");
      expect(codes(s([slot("token")]))).toContain("ports.channels[0].secrets[0].name:secret_name_invalid");
      expect(codes(s([slot("A"), slot("A")]))).toContain("ports.channels[0].secrets[1].name:duplicate");
      expect(codes(s([{ name: "W", label: "w", url: true }]))).toContain("ports.channels[0].secrets[0].url:url_not_allowed");
      expect(codes(s([slot("A", { value: "x" })]))).toContain("ports.channels[0].secrets[0].value:unknown_field");
    });
    // #1794 §2 [automapal-orcie-be-2]: what the channel can do with files; the owner still switches each way per binding.
    describe("files", () => {
      const f = (files: unknown) => ch([{ ...design, files }]);
      it("accepts the design's files and returns it from manifestPorts", () => {
        const files = { in: true, out: true, maxBytes: 20 * 1024 * 1024 };
        const r = validateManifest(f(files));
        expect(codes(f(files))).toEqual([]);
        if (r.ok) expect(manifestPorts(r.manifest).channels[0]?.files).toEqual(files);
        expect(codes(f({ in: true, out: false, maxBytes: 1024 }))).toEqual([]);
        expect(codes(f({ in: false, out: true, maxBytes: 25 * 1024 * 1024 }))).toEqual([]);
      });
      it("keeps maxBytes an integer from 1 KB to 25 MB", () => {
        for (const n of [1023, 25 * 1024 * 1024 + 1, 0, -1, 2048.5, "2048", null, Number.NaN, Infinity]) {
          expect(codes(f({ in: true, out: true, maxBytes: n })), String(n)).toContain("ports.channels[0].files.maxBytes:max_bytes_invalid");
        }
        expect(codes(f({ in: true, out: true }))).toContain("ports.channels[0].files.maxBytes:required");
      });
      it("needs in and out as booleans", () => {
        expect(codes(f({ in: "yes", out: true, maxBytes: 2048 }))).toContain("ports.channels[0].files.in:not_boolean");
        expect(codes(f({ in: true, maxBytes: 2048 }))).toContain("ports.channels[0].files.out:required");
        expect(codes(f({ in: true, out: 1, maxBytes: 2048 }))).toContain("ports.channels[0].files.out:not_boolean");
      });
      it("refuses a non-object and unknown fields", () => {
        for (const v of [true, "x", [], null]) expect(codes(f(v)), JSON.stringify(v)).toContain("ports.channels[0].files:not_object");
        expect(codes(f({ in: true, out: true, maxBytes: 2048, types: ["text/html"] }))).toContain("ports.channels[0].files.types:unknown_field");
      });
    });
  });

  describe("tools", () => {
    const tool = (over: Record<string, unknown> = {}) => ({ name: "find_chat", label: "read", description: "Look up a chat by name.", inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, ...over });
    it("accepts the design's tools", () => {
      const m = goodManifest({ tools: [tool({ name: "send_reply", label: "write" }), tool()] });
      expect(codes(m)).toEqual([]);
      const r = validateManifest(m);
      if (r.ok) expect(manifestPorts(r.manifest).tools.map((t) => t.name)).toEqual(["send_reply", "find_chat"]);
    });
    it("lets a plugin with only tools pass the no_ports check", () => {
      expect(codes(goodManifest({ ports: {}, tools: [tool()] }))).toEqual([]);
    });
    it("refuses more than 16, bad or duplicate names, and full names over 64", () => {
      const n = (k: number) => Array.from({ length: k }, (_, i) => tool({ name: `t${i}` }));
      expect(codes(goodManifest({ tools: n(16) }))).toEqual([]);
      expect(codes(goodManifest({ tools: n(17) }))).toContain("tools:too_many");
      for (const name of ["", "a b", "a.b", "x".repeat(65), 5]) expect(codes(goodManifest({ tools: [tool({ name })] })), String(name)).toContain("tools[0].name:tool_name_invalid");
      expect(codes(goodManifest({ tools: [tool(), tool()] }))).toContain("tools[1].name:duplicate");
      // "mcp__acme-chat__" is 16 characters, so 48 is the longest name for this id.
      expect(codes(goodManifest({ tools: [tool({ name: "x".repeat(48) })] }))).toEqual([]);
      expect(codes(goodManifest({ tools: [tool({ name: "x".repeat(49) })] }))).toContain("tools[0].name:tool_name_too_long");
    });
    it("needs label read or write, a plain description of 1 to 1024, and no other fields", () => {
      for (const label of [undefined, "", "admin", "READ"]) expect(codes(goodManifest({ tools: [tool({ label })] })), String(label)).toContain("tools[0].label:label_invalid");
      expect(codes(goodManifest({ tools: [tool({ description: "d".repeat(1024) })] }))).toEqual([]);
      expect(codes(goodManifest({ tools: [tool({ description: "d".repeat(1025) })] }))).toContain("tools[0].description:too_long");
      expect(codes(goodManifest({ tools: [tool({ description: "" })] }))).toContain("tools[0].description:required");
      expect(codes(goodManifest({ tools: [tool({ description: "a\u0007b" })] }))).toContain("tools[0].description:unsafe_text");
      expect(codes(goodManifest({ tools: [tool({ approval: "never" })] }))).toContain("tools[0].approval:unknown_field");
      expect(codes(goodManifest({ tools: {} }))).toContain("tools:not_list");
      expect(codes(goodManifest({ tools: ["x"] }))).toContain("tools[0]:not_object");
    });
    it("needs inputSchema to be an object schema of 16 KB at most", () => {
      for (const inputSchema of [undefined, [], "object", { type: "string" }, { properties: {} }, { type: ["object"] }]) {
        expect(codes(goodManifest({ tools: [tool({ inputSchema })] })), JSON.stringify(inputSchema)).toContain("tools[0].inputSchema:schema_invalid");
      }
      const big = (n: number) => ({ type: "object", description: "d".repeat(n) });
      const room = 16 * 1024 - JSON.stringify(big(0)).length;
      expect(codes(goodManifest({ tools: [tool({ inputSchema: big(room) })] }))).toEqual([]);
      expect(codes(goodManifest({ tools: [tool({ inputSchema: big(room + 1) })] }))).toContain("tools[0].inputSchema:schema_too_large");
    });
  });

  it("refuses an id that is Orcie's own connector name (§4.2)", () => {
    for (const id of ["orcie", "browser"]) expect(codes(goodManifest({ id })), id).toContain("id:id_reserved");
    expect(codes(goodManifest({ id: "orcie-chat" }))).toEqual([]);
  });

  it("refuses non-objects", () => {
    expect(codes([])).toEqual([":not_object"]);
    expect(codes(null)).toEqual([":not_object"]);
  });
});
