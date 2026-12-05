import type { ContainerInfo, ContainerRuntime, ContainerSpec } from "../ports.js";
/** In-memory runtime for CI: no Docker. Records what was created so tests can assert on it. */
export declare class FakeRuntime implements ContainerRuntime {
    readonly specs: Map<string, ContainerSpec>;
    readonly running: Set<string>;
    private port;
    private ports;
    ensure(spec: ContainerSpec): Promise<ContainerInfo>;
    inspect(agentId: string): Promise<ContainerInfo>;
    stop(agentId: string): Promise<void>;
    stopAll(): Promise<number>;
    removeWorkspace(): Promise<{
        containers: number;
        networks: number;
        volumes: number;
    }>;
    remove(agentId: string): Promise<void>;
    setLimits(agentId: string, l: {
        cpus: number;
        memoryMb: number;
    }): Promise<void>;
    logs(): Promise<string>;
    exec(): Promise<{
        code: number;
        stdout: string;
        stderr: string;
    }>;
}
