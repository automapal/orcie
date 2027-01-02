// #2038 S2 (Q150a) [automapal-orcie-fe-3]: the manifest's install `settings` and `ports.channels[].cloud`
// (docs/design/d2038-google-chat-shared-app.md §6.2). On main the manifest refuses both fields.
import { describe, expect, it } from "vitest";
import { validateManifest } from "../src/manifest.js";
import { goodManifest } from "./tarfix.js";

const codes = (m: unknown): string[] => {
  const r = validateManifest(m);
  return r.ok ? [] : r.problems.map((p) => `${p.path}:${p.code}`);
};
const mode = (over: Record<string, unknown> = {}) => ({
  id: "mode", type: "choice", label: "How Chat reaches this Orcie",
  options: [
    { value: "cloud", label: "Orcie app (recommended)", needs: "cloud", notice: "Messages pass through Orcie's cloud on their way here. The cloud doesn't keep them." },
    { value: "own", label: "My own Chat app (advanced)" },
  ],
  ...over,
});
const audience = { id: "audience", type: "audience", label: "Project number", when: { mode: "own" } };
const keySetting = { id: "key", type: "secret", slot: "BOT_KEY", label: "Service-account key", when: { mode: "own" } };
const chan = (over: Record<string, unknown> = {}) => ({ id: "spaces", label: "Chat spaces", hook: "events", cloud: "google", ...over });
const noCloud = () => { const { cloud: _c, ...rest } = chan(); return rest; };
/** The §6.2 example: a cloud channel, the BOT_KEY key slot (which needs `oauth`) and the three settings. */
const chat = (settings: unknown[] = [mode(), audience, keySetting], channel: Record<string, unknown> = chan()) => goodManifest({
  ports: { hooks: [{ path: "events" }], channels: [channel] },
  net: ["chat.googleapis.example"],
  secrets: [{ name: "BOT_KEY", label: "Service-account key", key: "rs256" }, { name: "OTHER", label: "Other", hosts: ["chat.googleapis.example"] }],
  oauth: { tokenUrl: "https://oauth2.googleapis.example/token", scopes: ["https://www.googleapis.example/auth/chat.bot"] },
  settings,
});

describe("#2038 §6.2: ports.channels[].cloud", () => {
  it("accepts the §6.2 example, and a channel without cloud as before", () => {
    expect(codes(chat())).toEqual([]);
    expect(codes(chat([], noCloud()))).toEqual([]);
    const r = validateManifest(chat());
    expect(r.ok && r.manifest.ports.channels?.[0]?.cloud).toBe("google");
  });

  it("refuses a bad provider name and a cloud channel without a hook", () => {
    for (const cloud of ["", "Google", "1google", "goo gle", "x".repeat(33), 7, true]) {
      expect(codes(chat([], chan({ cloud })))).toContain("ports.channels[0].cloud:cloud_invalid");
    }
    expect(codes(chat([], chan({ cloud: "a" + "b".repeat(31) })))).toEqual([]);
    const { hook: _h, ...noHook } = chan();
    expect(codes(chat([], noHook))).toContain("ports.channels[0].cloud:cloud_without_hook");
  });
});

describe("#2038 §6.2: settings", () => {
  it("a choice needs 2 to 4 options with unique, well-formed values", () => {
    expect(codes(chat([mode({ options: [{ value: "own", label: "Own" }] })]))).toContain("settings[0].options:too_few");
    const five = ["a", "b", "c", "d", "e"].map((value) => ({ value, label: value }));
    expect(codes(chat([mode({ options: five })]))).toContain("settings[0].options:too_many");
    expect(codes(chat([mode({ options: five.slice(0, 4) })]))).toEqual([]);
    expect(codes(chat([mode({ options: undefined })]))).toContain("settings[0].options:not_list");
    expect(codes(chat([mode({ options: [{ value: "own", label: "A" }, { value: "own", label: "B" }] })]))).toContain("settings[0].options[1].value:duplicate");
    expect(codes(chat([mode({ options: [{ value: "Own", label: "A" }, { value: "b", label: "B" }] })]))).toContain("settings[0].options[0].value:option_value_invalid");
    expect(codes(chat([mode({ options: [{ value: "a", label: "A", extra: 1 }, { value: "b", label: "B" }] })]))).toContain("settings[0].options[0].extra:unknown_field");
    expect(codes(chat([mode({ options: [{ value: "a", label: "" }, { value: "b", label: "B" }] })]))).toContain("settings[0].options[0].label:required");
    expect(codes(chat([mode({ options: ["a", "b"] })]))).toContain("settings[0].options[0]:not_object");
  });

  it("checks needs and notice, and keeps one option usable on an Orcie that isn't linked", () => {
    const opts = (first: Record<string, unknown>) => mode({ options: [{ value: "cloud", label: "Cloud", ...first }, { value: "own", label: "Own" }] });
    expect(codes(chat([opts({ needs: "relay" })]))).toContain("settings[0].options[0].needs:needs_invalid");
    expect(codes(chat([opts({ notice: "x".repeat(201) })]))).toContain("settings[0].options[0].notice:too_long");
    expect(codes(chat([opts({ notice: "x".repeat(200) })]))).toEqual([]);
    expect(codes(chat([opts({ notice: "a\u202eb" })]))).toContain("settings[0].options[0].notice:unsafe_text");
    const allCloud = mode({ options: [{ value: "a", label: "A", needs: "cloud" }, { value: "b", label: "B", needs: "cloud" }] });
    expect(codes(chat([allCloud]))).toContain("settings[0].options:no_usable_option");
    // needs: "cloud" with no channel the cloud may feed would offer a mode that can never deliver.
    expect(codes(chat([mode()], noCloud()))).toContain("settings[0].options[0].needs:needs_cloud_channel");
  });

  it("a when names an earlier choice and one of its values", () => {
    expect(codes(chat([mode(), { ...audience, when: { mode: "shared" } }]))).toContain("settings[1].when.mode:when_value_unknown");
    expect(codes(chat([mode(), { ...audience, when: { kind: "own" } }]))).toContain("settings[1].when.kind:when_unknown");
    // The choice must come first, so the form never waits on a field drawn later.
    expect(codes(chat([audience, mode()]))).toContain("settings[0].when.mode:when_unknown");
    expect(codes(chat([mode(), { ...audience, when: {} }]))).toContain("settings[1].when:when_invalid");
    expect(codes(chat([mode(), { ...audience, when: "own" }]))).toContain("settings[1].when:when_invalid");
    expect(codes(chat([mode(), { ...audience, when: { audience: "own" } }]))).toContain("settings[1].when.audience:when_unknown");
    expect(codes(chat([mode({ when: { mode: "own" } })]))).toContain("settings[0].when:unknown_field");
    expect(codes(chat([mode(), { id: "audience", type: "audience", label: "Project number" }]))).toEqual([]);
  });

  it("a secret field fills one top-level slot; an audience field names none", () => {
    expect(codes(chat([mode(), { ...keySetting, slot: "NOPE" }]))).toContain("settings[1].slot:slot_unknown");
    expect(codes(chat([mode(), { ...keySetting, slot: undefined }]))).toContain("settings[1].slot:slot_unknown");
    expect(codes(chat([mode(), keySetting, { ...keySetting, id: "key2" }]))).toContain("settings[2].slot:duplicate");
    expect(codes(chat([mode(), keySetting, { ...keySetting, id: "other", slot: "OTHER" }]))).toEqual([]);
    expect(codes(chat([mode(), { ...audience, slot: "BOT_KEY" }]))).toContain("settings[1].slot:unknown_field");
  });

  it("checks ids, types, labels and the entry count", () => {
    expect(codes(chat([mode(), { ...audience, id: "mode" }]))).toContain("settings[1].id:duplicate");
    expect(codes(chat([mode({ id: "Mode" })]))).toContain("settings[0].id:setting_id_invalid");
    expect(codes(chat([mode(), { ...audience, type: "text" }]))).toContain("settings[1].type:setting_type_invalid");
    expect(codes(chat([mode({ label: "x".repeat(65) })]))).toContain("settings[0].label:too_long");
    expect(codes(chat(["mode"]))).toContain("settings[0]:not_object");
    expect(codes(chat(Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, type: "audience", label: "A" }))))).toContain("settings:too_many");
    expect(codes(chat(Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, type: "audience", label: "A" }))))).toEqual([]);
    expect(codes(goodManifest({ settings: {} }))).toContain("settings:not_list");
  });
});
