import type { ContainerInfo, ContainerRuntime, ContainerSpec } from "../ports.js";

/** In-memory runtime for CI: no Docker. Records what was created so tests can assert on it. */
export class FakeRuntime implements ContainerRuntime {
  readonly specs = new Map<string, ContainerSpec>();
  readonly running = new Set<string>();
  private port = 40000;
  private ports = new Map<string, number>();
  async ensure(spec: ContainerSpec): Promise<ContainerInfo> {
    this.specs.set(spec.agentId, spec);
    this.running.add(spec.agentId);
    if (!this.ports.has(spec.agentId)) this.ports.set(spec.agentId, ++this.port);
    return this.inspect(spec.agentId);
  }
  async inspect(agentId: string): Promise<ContainerInfo> {
    const s = this.specs.get(agentId);
    if (!s) return { state: "missing" };
    return this.running.has(agentId) ? { state: "running", image: s.image, hostPort: this.ports.get(agentId)! } : { state: "stopped", image: s.image };
  }
  async stop(agentId: string) { this.running.delete(agentId); }
  async stopAll() { const n = this.running.size; this.running.clear(); return n; }
  async removeWorkspace() { const n = this.specs.size; this.running.clear(); this.specs.clear(); this.ports.clear(); return { containers: n, networks: 0, volumes: 0 }; }
  async remove(agentId: string) { this.running.delete(agentId); this.specs.delete(agentId); this.ports.delete(agentId); }
  async setLimits(agentId: string, l: { cpus: number; memoryMb: number }) {
    const s = this.specs.get(agentId); if (s) this.specs.set(agentId, { ...s, ...l });
  }
  async logs() { return ""; }
  async exec() { return { code: 0, stdout: "", stderr: "" }; }
}
