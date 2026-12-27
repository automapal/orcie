// [automapal-orcie-fe-2] PR 1495 nit: install (`uploadPlugin`) and update (`uploadPluginUpdate`) send the same multipart
// POST /api/plugins/packages through one helper, and each still maps a refusal its own way.
import { describe, expect, it, vi } from "vitest";
import { Api, PluginRefusedError, PluginUpdateRefusedError, SignedOutError } from "../../src/api";
import { PLUGIN_LIMITS } from "../../src/contract";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const manifest = { id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20" };
const answer = { pendingId: "p_1", badge: "verified", manifest };

type Sent = { url: string; init: RequestInit };
function setup(reply: () => Response, signedIn = true) {
  const sent: Sent[] = [];
  const onSignedOut = vi.fn();
  const api = new Api({
    onSignedOut,
    fetch: (async (url: string | URL | Request, init: RequestInit = {}) => {
      if (String(url) === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      sent.push({ url: String(url), init });
      return reply();
    }) as unknown as typeof fetch,
  });
  return { api, sent, onSignedOut, ready: signedIn ? api.session() : Promise.resolve() };
}

const both = [
  ["uploadPlugin", (api: Api, f: Blob, s?: Blob) => api.uploadPlugin(f, s)],
  ["uploadPluginUpdate", (api: Api, f: Blob, s?: Blob) => api.uploadPluginUpdate(f, s)],
] as const;

describe("plugin package upload (install and update share one request)", () => {
  it.each(both)("%s posts file and sig as multipart with the CSRF header and no Content-Type", async (_n, up) => {
    const { api, sent, ready } = setup(() => json(answer));
    await ready;
    const file = new Blob(["pkg"]), sig = new Blob(["sig"]);
    const p = await up(api, file, sig);
    expect(p.pendingId).toBe("p_1");
    expect(sent).toHaveLength(1);
    const { url, init } = sent[0];
    expect(url).toBe("/api/plugins/packages");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toEqual({ Accept: "application/json", "X-CSRF-Token": "tok" });
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect([...form.keys()]).toEqual(["file", "sig"]);
  });

  it.each(both)("%s leaves sig out when there is none", async (_n, up) => {
    const { api, sent, ready } = setup(() => json(answer));
    await ready;
    await up(api, new Blob(["pkg"]));
    expect([...(sent[0].init.body as FormData).keys()]).toEqual(["file"]);
  });

  it.each(both)("%s signs out on 401", async (_n, up) => {
    const { api, onSignedOut, ready } = setup(() => json({}, 401));
    await ready;
    await expect(up(api, new Blob(["pkg"]))).rejects.toBeInstanceOf(SignedOutError);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it.each(both)("%s refuses before the session loads, without sending", async (_n, up) => {
    const { api, sent } = setup(() => json(answer), false);
    await expect(up(api, new Blob(["pkg"]))).rejects.toThrow("session not loaded");
    expect(sent).toHaveLength(0);
  });

  it.each(both)("%s refuses a file over the limit without sending", async (_n, up) => {
    const { api, sent, ready } = setup(() => json(answer));
    await ready;
    const big = { size: PLUGIN_LIMITS.packageBytes + 1 } as Blob;
    await expect(up(api, big)).rejects.toMatchObject({ status: 413 });
    expect(sent).toHaveLength(0);
  });

  it("an install refusal is a PluginRefusedError, an update refusal a PluginUpdateRefusedError, with the same words", async () => {
    const body = { code: "bad_manifest", field: "ports.notify[0].id", range: "^1" };
    const { api, ready } = setup(() => json(body, 400));
    await ready;
    const install = await api.uploadPlugin(new Blob(["pkg"])).catch((e: unknown) => e);
    const update = await api.uploadPluginUpdate(new Blob(["pkg"])).catch((e: unknown) => e);
    expect(install).toBeInstanceOf(PluginRefusedError);
    expect(install).not.toBeInstanceOf(PluginUpdateRefusedError);
    expect(update).toBeInstanceOf(PluginUpdateRefusedError);
    for (const e of [install, update]) expect(e).toMatchObject({ status: 400, code: "bad_manifest", manifestField: "ports.notify[0].id", range: "^1" });
  });
});
