// PR 1495 nit: install and Update share one upload request (POST /api/plugins/packages). [automapal-orcie-fe-2]
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, PluginRefusedError, PluginUpdateRefusedError, SignedOutError } from "../../src/api";
import { PLUGIN_LIMITS } from "../../src/contract";

const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const answer = { pendingId: "p_1", badge: "unsigned", manifest: { id: "hello", name: "Hello", version: "1.0.0" } };

type Call = { url: string; init: RequestInit };
async function apiWith(reply: () => Response) {
  const calls: Call[] = [];
  const onSignedOut = vi.fn();
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    if (url === "/api/session") return json(session);
    calls.push({ url, init: init ?? {} });
    return reply();
  }) as typeof fetch;
  const api = new Api({ fetch: f, onSignedOut });
  await api.session();
  return { api, calls, onSignedOut };
}

const upload = {
  install: (api: Api, file: Blob, sig?: Blob) => api.uploadPlugin(file, sig),
  update: (api: Api, file: Blob, sig?: Blob) => api.uploadPluginUpdate(file, sig),
};

describe("plugin upload helper", () => {
  it.each(["install", "update"] as const)("%s: posts file and sig as multipart with the CSRF token", async (kind) => {
    const { api, calls } = await apiWith(() => json(answer));
    const file = new Blob(["zip"]), sig = new Blob(["sig"]);
    const p = await upload[kind](api, file, sig);
    expect(p.pendingId).toBe("p_1");
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe("/api/plugins/packages");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toMatchObject({ Accept: "application/json", "X-CSRF-Token": "tok_1" });
    const body = init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect([...body.keys()]).toEqual(["file", "sig"]);
  });

  it.each(["install", "update"] as const)("%s: no sig field without a sig", async (kind) => {
    const { api, calls } = await apiWith(() => json(answer));
    await upload[kind](api, new Blob(["zip"]));
    expect([...(calls[0].init.body as FormData).keys()]).toEqual(["file"]);
  });

  it.each([
    ["install", PluginRefusedError, false],
    ["update", PluginUpdateRefusedError, true],
  ] as const)("%s: a 400 refusal keeps its own error class, code, field and range", async (kind, cls, isUpdate) => {
    const { api } = await apiWith(() => json({ code: "bad_manifest", field: "manifest.version", range: "^2.0" }, 400));
    const e = await upload[kind](api, new Blob(["zip"])).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(cls);
    expect(e instanceof PluginUpdateRefusedError).toBe(isUpdate);
    expect(e).toMatchObject({ status: 400, code: "bad_manifest", manifestField: "manifest.version", range: "^2.0" });
  });

  it.each(["install", "update"] as const)("%s: the code may come in `error`", async (kind) => {
    const { api } = await apiWith(() => json({ error: "bad_signature" }, 400));
    await expect(upload[kind](api, new Blob(["zip"]))).rejects.toMatchObject({ status: 400, code: "bad_signature" });
  });

  it.each(["install", "update"] as const)("%s: 401 signs out", async (kind) => {
    const { api, onSignedOut } = await apiWith(() => json({ code: "session_expired" }, 401));
    await expect(upload[kind](api, new Blob(["zip"]))).rejects.toBeInstanceOf(SignedOutError);
    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it("oversize: each keeps its own code and nothing is sent", async () => {
    const { api, calls } = await apiWith(() => json(answer));
    const big = { size: PLUGIN_LIMITS.packageBytes + 1 } as Blob;
    const a = await api.uploadPlugin(big).catch((x: unknown) => x);
    expect(a).toBeInstanceOf(PluginRefusedError);
    expect(a).toMatchObject({ status: 413, code: "too_big_file" });
    const b = await api.uploadPluginUpdate(big).catch((x: unknown) => x);
    expect(b).toBeInstanceOf(ApiError);
    expect(b instanceof PluginRefusedError).toBe(false);
    expect(b).toMatchObject({ status: 413, code: "too_big" });
    expect(calls).toHaveLength(0);
  });

  it("without a loaded session nothing is sent", async () => {
    const f = vi.fn(async () => json(answer)) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await expect(api.uploadPlugin(new Blob(["zip"]))).rejects.toThrow("session not loaded");
    await expect(api.uploadPluginUpdate(new Blob(["zip"]))).rejects.toThrow("session not loaded");
    expect(f).not.toHaveBeenCalled();
  });
});
