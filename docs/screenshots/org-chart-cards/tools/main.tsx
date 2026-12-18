import { createRoot } from "/data/orcie/node_modules/react-dom/client.js";
import "/data/orcie/apps/web/src/styles.css";
import { OrgChart, type OrgChartAgent } from "/data/orcie/apps/web/src/OrgChart";
const a = (id: string, name: string, role?: string, manager?: string, team?: string, extra: Partial<OrgChartAgent> = {}): OrgChartAgent =>
  ({ id, name, status: "idle", dmId: "dm-" + id, ...(role ? { profile: { role } } : {}), org: { ...(manager ? { manager } : {}), ...(team ? { team } : {}) }, ...extra } as unknown as OrgChartAgent);
const agents: OrgChartAgent[] = [
  a("hr", "HR", "Hires and onboards agents", undefined, undefined, { role: "hr" } as never),
  a("lead", "Lead", "Splits the work into issues and reviews every pull request before it merges", undefined, "Platform"),
  a("x", "Ada"),
  a("fe", "automapal-orcie-frontend-with-a-very-long-name-that-has-no-spaces", "Frontend engineer", "lead", "Platform"),
  a("be", "Bo", "Backend", "lead", "Platform", { status: "working", workingIn: ["r"] } as never),
  a("zh", "前端工程师小林", "负责平台界面的组件、布局、状态处理、无障碍和性能", "lead"),
  a("d1", "Deep one", "Level 3", "fe"), a("d1b", "Deep sibling with a longer name", "Level 3, a longer role line", "fe"),
  a("d2", "Deep two", "Level 4", "d1"), a("d3", "Deep three", "Level 5", "d2"), a("d4", "Deep four, a long name at the deepest level", "Level 6 with a long role that must wrap", "d3"), a("d4b", "D4", "Level 6", "d3"),
];
const menu = () => <button type="button" className="onode-edit" aria-label="menu">⋯</button>;
createRoot(document.getElementById("root")!).render(
  <div className="app has-selection"><nav className="sidebar" /><main className="chat">
    <OrgChart agents={agents} onOpen={() => undefined} onBack={() => undefined} onSave={async () => undefined} menuFor={menu} />
  </main></div>);
