import { readFileSync } from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDockerRuntime } from "../src/adapters/docker-runtime.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { down, printStatus } from "../src/cli/ops.js";
// D34: containers are ours only by label. These tests are written ahead of the code and turn on by
// themselves once the label constant appears in the Docker runtime, so they never make main red
// for a change nobody has started yet. Until then they are reported as skipped.
const LABEL = "com.automapal.orcie.workspace";
const RUNTIME_SRC = readFileSync(new URL("../src/adapters/docker-runtime.ts", import.meta.url), "utf8");
const OPS_SRC = readFileSync(new URL("../src/cli/ops.ts", import.meta.url), "utf8");
// ORCIE_D34=1 forces them on, so the implementer can run them before the constant exists.
const d34 = process.env["ORCIE_D34"] === "1" || RUNTIME_SRC.includes(LABEL);
const spec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: { AGENT_TOKEN: "t" }, cpus: 1, memoryMb: 512, servicePort: 7000 };
/**
 * A scripted Docker CLI. `labels` is the label set of the container named after the agent (undefined: no such
 * container until `run` creates one, which then carries our label). `ps` with our label filter returns `ours` ids;
 * any other `ps` would also return the decoy, so a name-based listing is caught.
 */
const OURS_ID = "a".repeat(12);
const DECOY_ID = "b".repeat(12);
function docker(o = {}) {
    const calls = [];
    let labels = o.labels;
    const body = () => JSON.stringify({ State: { Running: true }, Image: "sha256:aaa", Config: { Image: "orcie-agent:1", Labels: labels ?? {} }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } });
    const exec = async (argv) => {
        calls.push([...argv]);
        const filters = argv.filter((_, i) => argv[i - 1] === "--filter");
        if (argv[0] === "ps") {
            const byLabel = filters.some((f) => f.startsWith(`label=${LABEL}=`));
            return { code: 0, stdout: (byLabel ? (o.ours ?? []) : [DECOY_ID, ...(o.ours ?? [])]).join("\n") + "\n", stderr: "" };
        }
        const sub = argv[0] === "container" ? argv[1] : argv[0];
        const rest = argv[0] === "container" ? argv.slice(2) : argv.slice(1);
        if (sub === "inspect") {
            const target = rest[rest.length - 1];
            if (/^[a-f0-9]{12,64}$/.test(target))
                return { code: 0, stdout: `${(o.labelsById ?? {})[target] ?? ""}\n`, stderr: "" };
            return labels === undefined ? { code: 1, stdout: "", stderr: "No such container" } : { code: 0, stdout: body(), stderr: "" };
        }
        if (argv[0] === "image")
            return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
        if (argv[0] === "run") {
            labels = { [LABEL]: "default" };
            return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
    };
    return { exec, calls };
}
describe.skipIf(!d34)("D34: static coverage of the Docker runtime source", () => {
    it("never filters or matches containers by a name prefix", () => {
        expect(RUNTIME_SRC).not.toMatch(/name=\^/);
        expect(RUNTIME_SRC).not.toMatch(/["'`]name=/);
        expect(RUNTIME_SRC).not.toMatch(/startsWith\(\s*prefix/);
    });
    it("every --filter in the source is a label filter on our label", () => {
        const filters = [...RUNTIME_SRC.matchAll(/"--filter",\s*(`[^`]*`|"[^"]*")/g)].map((m) => m[1]);
        expect(filters.length).toBeGreaterThan(0);
        // The filter value may be built from a variable (label=${label}), but it must be a label filter.
        for (const f of filters)
            expect(f, f).toMatch(/^[`"]label=/);
    });
    it("names containers automapal-orcie-<workspace>-<agent> and sets the label and a hard memory limit at run", () => {
        expect(RUNTIME_SRC).toMatch(/automapal-orcie-/);
        expect(RUNTIME_SRC).toMatch(/"--label"/);
        expect(RUNTIME_SRC).toMatch(/"--memory-swap"/);
    });
});
describe.skipIf(!d34)("D34: behaviour against a scripted Docker CLI", () => {
    it("run carries the workspace label, the collision-safe name, and memory-swap equal to memory", async () => {
        const s = docker({});
        await createDockerRuntime({ workspaceId: "default", exec: s.exec }).ensure(spec);
        const run = s.calls.find((c) => c[0] === "run");
        expect(run).toEqual(expect.arrayContaining(["--label", `${LABEL}=default`]));
        expect(run[run.indexOf("--name") + 1]).toBe("automapal-orcie-default-alice");
        expect(run[run.indexOf("--memory-swap") + 1]).toBe(run[run.indexOf("--memory") + 1]);
    });
    it("stopAll lists by label only, so a decoy with an orcie- name and no label is left alone", async () => {
        const s = docker({ ours: [OURS_ID], labelsById: { [OURS_ID]: "default", [DECOY_ID]: "" } });
        const n = await createDockerRuntime({ workspaceId: "default", exec: s.exec }).stopAll();
        const ps = s.calls.find((c) => c[0] === "ps");
        expect(ps.filter((_, i) => ps[i - 1] === "--filter").some((f) => f === `label=${LABEL}=default`)).toBe(true);
        expect(ps.join(" ")).not.toContain("name=");
        const stopped = s.calls.filter((c) => c[0] === "stop").map((c) => c[c.length - 1]);
        expect(stopped).toEqual([OURS_ID]);
        expect(stopped).not.toContain(DECOY_ID);
        expect(n).toBe(1);
    });
    it("stopAll with nothing of ours running stops nothing and returns 0, even when foreign orcie- containers exist", async () => {
        const s = docker({ ours: [] });
        expect(await createDockerRuntime({ workspaceId: "default", exec: s.exec }).stopAll()).toBe(0);
        expect(s.calls.some((c) => c[0] === "stop")).toBe(false);
    });
    it("a container with our name but without our label is treated as foreign: not ours to inspect, stop, remove or exec", async () => {
        const s = docker({ labels: {} });
        const rt = createDockerRuntime({ workspaceId: "default", exec: s.exec });
        expect((await rt.inspect("alice")).state).toBe("missing");
        await expect(rt.stop("alice")).rejects.toThrow();
        await expect(rt.remove("alice")).rejects.toThrow();
        await expect(rt.exec("alice", ["true"])).rejects.toThrow();
        expect(s.calls.filter((c) => ["stop", "rm", "exec", "update", "logs"].includes(c[0]))).toEqual([]);
    });
    it("an id returned by the label filter is re-checked: a mismatching label on the id is not stopped", async () => {
        const s = docker({ ours: [OURS_ID], labelsById: { [OURS_ID]: "other" } });
        expect(await createDockerRuntime({ workspaceId: "default", exec: s.exec }).stopAll()).toBe(0);
        expect(s.calls.some((c) => c[0] === "stop")).toBe(false);
    });
    it("another workspace's label does not count as ours", async () => {
        const s = docker({ labels: { [LABEL]: "other" } });
        const rt = createDockerRuntime({ workspaceId: "default", exec: s.exec });
        expect((await rt.inspect("alice")).state).toBe("missing");
    });
});
// ---------------------------------------------------------------- down / status output (D34)
let root;
let dataDir;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d34-")); dataDir = join(root, ".data"); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
function deps(logs) {
    const credentials = openFileCredentials(dataDir, "default");
    const d = {
        root, dataDir, workspaceId: "default", credentials, runtime: new FakeRuntime(), nodeVersion: "v22.23.4",
        log: (l) => logs.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
        run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
        get: async () => undefined, post: async () => undefined,
        spawnServer: () => 1, alive: () => false, signal: () => { }, sleep: async () => { }, signInClaude: async () => { },
    };
    return d;
}
describe.skipIf(!d34)("D34: down and status say what they acted on", () => {
    it("down with nothing running says so, names the data folder and port, and exits non-zero", async () => {
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, mode: "fake", port: 8097, model: "m", image: "orcie-agent:1" }));
        const logs = [];
        const code = await down(deps(logs), 0);
        const out = logs.join("\n");
        expect(code).not.toBe(0);
        expect(out).toMatch(/nothing|not running|no server|was not running/i);
        expect(out).toContain(dataDir);
        expect(out).toContain("8097");
        expect(out).not.toMatch(/^Stopped\.\s*$/m);
    });
    it("status names the data folder and port it checked", async () => {
        mkdirSync(dataDir, { recursive: true });
        writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, mode: "fake", port: 8097, model: "m", image: "orcie-agent:1" }));
        const logs = [];
        await printStatus(deps(logs));
        const out = logs.join("\n");
        expect(out).toContain(dataDir);
        expect(out).toContain("8097");
    });
    it("the ops source no longer prints an unconditional Stopped.", () => {
        expect(OPS_SRC).not.toMatch(/log\(`Stopped\.\$\{/);
    });
});
describe("D34 gate", () => {
    it("reports whether the D34 tests are active (they turn on when the label constant appears in the runtime)", () => {
        expect(typeof d34).toBe("boolean");
    });
});
