import { createRoot } from "/data/orcie/node_modules/react-dom/client.js";
import "@web/styles.css";
import { HireForm } from "@web/HireForm";
import { ResourcesDialog } from "@web/ResourcesDialog";
// The server's order (Claude first), Claude not signed in: the owner's case.
const P = [
  { id: "claude", name: "Claude", signedIn: false, models: ["sonnet", "opus"], defaultModel: "sonnet" },
  { id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat", "deepseek-reasoner"], defaultModel: "deepseek-chat" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
];
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [{ label: "Small", cpus: 1, memoryMb: 2048 }, { label: "Medium", cpus: 2, memoryMb: 4096 }] };
const view = new URLSearchParams(location.search).get("view");
createRoot(document.getElementById("root")!).render(
  <div className="app has-selection"><nav className="sidebar" /><main className="chat" data-testid="org-chart" style={{ overflow: "auto" }}>
    {view === "res"
      ? <ResourcesDialog name="Ada" current={{ cpus: 1, memoryMb: 2048, model: "deepseek-chat" }} load={async () => ({ host, models: ["deepseek-chat", "deepseek-reasoner"], providerName: "DeepSeek", providerId: "deepseek", providers: P })}
          onSave={async () => undefined} onClose={() => undefined} onOpenProviders={() => undefined} />
      : <HireForm agents={[]} takenNames={[]} loadProviders={async () => P} onOpenSettings={() => undefined} onDone={() => undefined} onSkip={() => undefined} onCancel={() => undefined} />}
  </main></div>);
