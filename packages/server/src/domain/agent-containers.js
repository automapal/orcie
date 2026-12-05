/** The image label naming the build an image came from (setup and `up` set it; see cli/ops.ts). */
export const IMAGE_BUILD_LABEL = "com.automapal.orcie.version";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
/**
 * Per-agent container lifecycle: its storage folder, its own token (issued once, spec 02.5), and the image of its provider (P1).
 * No provider credential enters any container (D46): the env is the agent's own token and the service port, nothing else.
 */
export function createAgentContainers(opts) {
    const current = new Set(); // images already found to match this build; a rebuild means a server restart (up)
    const requireBuild = async (image) => {
        if (!opts.build || current.has(image) || !opts.runtime.imageLabel)
            return;
        const got = await opts.runtime.imageLabel(image, IMAGE_BUILD_LABEL);
        if (got !== opts.build)
            throw new Error(`the agent image ${image.slice(0, 80)} is not from this Orcie; run \`orcie setup\``);
        current.add(image);
    };
    const token = (agentId) => opts.credentials.get("agent", agentId);
    let limitsFor = () => undefined;
    let browserFor = () => false;
    let browserOffFor;
    let providerFor = () => undefined;
    const imageFor = (providerId) => {
        if (providerId === "claude")
            return opts.image;
        const img = opts.images?.[providerId];
        if (!img)
            throw new Error(`no agent image for provider ${providerId.slice(0, 40)}`);
        return img;
    };
    const api = {
        token,
        useLimits(fn) { limitsFor = fn; },
        useBrowser(fn) { browserFor = fn; },
        useBrowserOff(fn) { browserOffFor = fn; },
        useProvider(fn) { providerFor = fn; },
        canRun: (providerId) => providerId === "claude" || !!opts.images?.[providerId],
        async stopBrowser(agentId) { try {
            await opts.runtime.stopBrowser?.(agentId);
        }
        catch (e) {
            console.error("browser stop failed:", e instanceof Error ? e.message : "unknown error");
        } },
        async browserLive(agentId) { return opts.runtime.browserLive?.(agentId); },
        async browserControl(agentId, command, timeoutMs) { return opts.runtime.browserControl?.(agentId, command, timeoutMs); },
        storageDir: (agentId) => join(opts.dataDir, "agents", agentId),
        async recreate(agentId) {
            await opts.runtime.remove(agentId);
            return api.ensure(agentId);
        },
        async halt(agentId) {
            // Resolves only once the container is confirmed not running; a stop that fails on a live container throws (QA, 6a841b5).
            try {
                await opts.runtime.stop(agentId);
            }
            catch (e) {
                if ((await opts.runtime.inspect(agentId)).state === "running")
                    throw e;
            }
            if ((await opts.runtime.inspect(agentId)).state === "running")
                throw new Error("the agent's container is still running");
        },
        async engine() { try {
            return await opts.runtime.engine?.();
        }
        catch {
            return undefined;
        } },
        async setLimits(agentId, l) {
            if ((await opts.runtime.inspect(agentId)).state === "missing")
                return;
            await opts.runtime.setLimits(agentId, l);
        },
        async retire(agentId) {
            await opts.runtime.remove(agentId);
            opts.credentials.remove("agent", agentId);
        },
        async ensure(agentId) {
            const providerId = providerFor(agentId) ?? "claude";
            // Refused before anything is made: the provider must be signed in, and have an image (fails closed, never another one's).
            if (!opts.credentials.get("provider", providerId))
                throw new Error(`${providerId.slice(0, 40)} is not signed in`);
            const image = imageFor(providerId);
            await requireBuild(image);
            let t = token(agentId);
            if (!t) {
                t = randomBytes(32).toString("hex");
                opts.credentials.put("agent", agentId, t);
            }
            const storageDir = join(opts.dataDir, "agents", agentId);
            mkdirSync(storageDir, { recursive: true, mode: 0o700 });
            // The browser's storage is its own folder, outside the agent's: the agent's container never has the path (B2).
            const browserDir = join(opts.dataDir, "browser", agentId);
            // The browser sidecar is a Claude agent's only (a Codex agent has no browser tools in P1).
            const browser = opts.browser && providerId === "claude" && browserFor(agentId) ? (mkdirSync(browserDir, { recursive: true, mode: 0o700 }), { ...opts.browser, storageDir: browserDir }) : undefined;
            if (browser)
                await requireBuild(browser.image);
            const info = await opts.runtime.ensure({
                ...(browser ? { browser } : {}),
                agentId, image, storageDir, env: { AGENT_TOKEN: t, AGENT_PORT: "7000" },
                ...(limitsFor(agentId) ?? { cpus: opts.cpus ?? 1, memoryMb: opts.memoryMb ?? 2048 }), servicePort: 7000,
                ...(opts.user ? { user: opts.user } : {}),
            });
            if (browser)
                browserOffFor?.(agentId, info.browserOff);
            return info;
        },
    };
    return api;
}
