import { createRoot } from "/data/orcie/node_modules/react-dom/client.js";
import { useContext, useEffect, type Context } from "react";
import "@web/styles.css";
import { ChatHeader } from "@web/ChatHeader";
import { AgentMenu } from "@web/AgentMenu";
import * as HN from "@hn";

// The real ChatHeader and AgentMenu in the app's grid. The menu's note after a resource change is the owner's sentence,
// shown the way each tree shows it: inline beside the buttons on main, through the header's banner on the branch.
type Setter = ((n: { text: string; error: boolean } | undefined) => void) | undefined;
const ctx = (HN as { HeaderNoteContext?: Context<Setter> }).HeaderNoteContext;
const zh = localStorage.getItem("orcie.locale") === "zh-CN";
const NOTE = zh ? "HR 现在有 1 CPU、2 GB。它会在当前回复完成后改用 gpt-6-luna，然后重启；记忆和工作都会保留。"
  : "HR now has 1 CPU, 2 GB. It moves to gpt-6-luna once its current reply is done, then restarts; memory and work carry over.";
const useHeader = (): Setter => (ctx ? useContext(ctx) : undefined);
function Menu() {
  const toHeader = useHeader();
  useEffect(() => { toHeader?.({ text: NOTE, error: false }); }, [toHeader]);
  return <span className="agent-menu"><AgentMenu agent={{ id: "hr", name: "HR", role: "hr" }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}) }} onLaidOff={() => undefined} showRestart />
    {toHeader ? null : <span className="agent-menu-note" role="status">{NOTE}</span>}</span>;
}
const conv = { id: "dm-hr", kind: "owner-dm", title: "HR", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as never;
const hr = { id: "hr", name: "HR", status: "provider_signed_out", model: "gpt-6-luna", profile: { role: "Hires and onboards agents for the whole team" } };
createRoot(document.getElementById("root")!).render(
  <div className="app has-selection"><nav className="sidebar" /><main className="chat" data-testid="org-chart">
    <ChatHeader conversation={conv} agent={hr} working={false} isOwner resources="1 CPU, 2 GB" onOpenSettings={() => undefined} onEditProfile={() => undefined} agentMenu={<Menu />} />
    <div style={{ flex: 1 }} />
  </main></div>);
