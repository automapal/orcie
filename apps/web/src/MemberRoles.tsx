// [Codex] Optional local account tools. API capabilities come from the authenticated session.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, type Api } from "./api";
import { useT, type TKey } from "./i18n";
import "./MemberRoles.css";

const permissions = ["room", "hire", "external", "own", "share", "assigned"] as const;
type Permission = (typeof permissions)[number];
type Role = { id: string; name: string; permissions: Permission[] };
type Person = { id: string; name: string; roleId: string; writable: boolean };
type Agent = { id: string; name: string; external: boolean; shared: string[]; granted: string[] };
type Policy = { version: number; roles: Role[]; people: Person[]; defaultId: string };
type Workspace = { role: Role; writable: boolean; people: Person[]; agents: Agent[]; managed: { name: string; id: string }[] };
type Connection = { token: string; endpoint: string };
type Action = (body: Record<string, unknown>, path?: string, method?: "PATCH" | "POST") => Promise<boolean>;
const key = (k: Permission): TKey => ("memberRoles." + k) as TKey;
const roleName = (r: Role | undefined, t: ReturnType<typeof useT>) =>
  !r || r.id === "native"
    ? t("memberRoles.native")
    : r.id === "employee" && r.name === "Employee"
      ? t("memberRoles.employee")
      : r.name;

function Admin({ policy, act }: { policy: Policy; act: Action }) {
  const t = useT();
  const [tab, setTab] = useState<"people" | "roles">("people");
  const [selected, pick] = useState("employee");
  const [signup, choose] = useState(policy.defaultId);
  const savedName = useRef<string | null>(null);
  useEffect(() => {
    choose(policy.defaultId);
    if (savedName.current) {
      const saved = policy.roles.find((r) => r.name === savedName.current);
      if (saved) pick(saved.id);
      savedName.current = null;
    }
  }, [policy]);
  const slots = [{ id: "native", name: "", permissions: [] }, ...policy.roles];
  const item = slots.find((r) => r.id === selected);
  function options() {
    return slots.map((r) => (
      <option key={r.id} value={r.id}>
        {roleName(r, t)}
      </option>
    ));
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (item && !window.confirm(t("memberRoles.review"))) return;
    const name = String(form.get("name")).trim();
    savedName.current = selected ? null : name;
    if (!(await act({ op: "save", id: selected, name, permissions: form.getAll("perm") }))) savedName.current = null;
  }
  return (
    <>
      <div className="mr-tabs">
        <button type="button" aria-pressed={tab === "people"} onClick={() => setTab("people")}>
          {t("memberRoles.people")}
        </button>
        <button type="button" aria-pressed={tab === "roles"} onClick={() => setTab("roles")}>
          {t("memberRoles.roles")}
        </button>
      </div>
      {tab === "people" ? (
        <>
          <section>
            <div className="mr-flex">
              <strong>{t("memberRoles.signup")}</strong>
              <select aria-label={t("memberRoles.signup")} value={signup} onChange={(e) => choose(e.target.value)}>
                {options()}
              </select>
              <button disabled={signup === policy.defaultId} onClick={() => void act({ op: "default", id: signup })}>
                {t("memberRoles.apply")}
              </button>
            </div>
            <p>{t("memberRoles.defaultNote")}</p>
          </section>
          <h3>
            {t("memberRoles.people")} · {policy.people.length}
          </h3>
          <p>{t("memberRoles.adminNote")}</p>
          {policy.people.map((p) => (
            <form
              key={p.id + ":" + p.roleId}
              className="mr-flex mr-row"
              onSubmit={(e) => {
                e.preventDefault();
                const id = new FormData(e.currentTarget).get("id");
                if (id !== p.roleId && window.confirm(t("memberRoles.confirmAssignment", { name: p.name })))
                  void act({ op: "assign", id, personId: p.id });
              }}
            >
              <div>
                <strong>{p.name}</strong>
                <small>
                  {p.id}
                  {!p.writable ? " · " + t("memberRoles.readonly") : ""}
                </small>
              </div>
              <select name="id" defaultValue={p.roleId} aria-label={p.name}>
                {options()}
              </select>
              <button>{t("memberRoles.change")}</button>
            </form>
          ))}
          {!policy.people.length && <p>{t("memberRoles.empty")}</p>}
        </>
      ) : (
        <>
          <div className="mr-flex">
            <select aria-label={t("memberRoles.roleName")} value={selected} onChange={(e) => pick(e.target.value)}>
              {options()}
              <option value="">{t("memberRoles.add")}</option>
            </select>
            <button onClick={() => pick("")}>＋ {t("memberRoles.add")}</button>
          </div>
          {selected === "native" ? (
            <p>{t("memberRoles.locked")}</p>
          ) : (
            <form key={selected + ":" + policy.version} onSubmit={(e) => void save(e)}>
              <label>
                {t("memberRoles.name")}
                <input name="name" required maxLength={50} defaultValue={item ? roleName(item, t) : ""} />
              </label>
              <div className="mr-grid">
                {permissions.map((k) => (
                  <label key={k} className="mr-check">
                    <input type="checkbox" value={k} name="perm" defaultChecked={item?.permissions.includes(k) ?? false} />
                    {t(key(k))}
                  </label>
                ))}
              </div>
              <p>{t("memberRoles.hint")}</p>
              <div className="mr-flex">
                <button className="mr-main primary">{t("memberRoles.save")}</button>
                {item && selected !== "employee" && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (window.confirm(t("memberRoles.review")) && (await act({ op: "delete", id: selected }))) pick("employee");
                    }}
                  >
                    {t("memberRoles.remove")}
                  </button>
                )}
              </div>
            </form>
          )}
        </>
      )}
      <footer>
        <strong>{t("memberRoles.owner")}</strong>
        <p>{t("memberRoles.reserved")}</p>
      </footer>
    </>
  );
}

function Sharing({ data, agent, act }: { data: Workspace; agent: Agent; act: Action }) {
  const t = useT();
  const [recipient, set] = useState("");
  const shared = agent.shared.includes(recipient);
  const locked = !shared && agent.granted.includes(recipient);
  return (
    <div className="mr-flex">
      <select aria-label={t("memberRoles.choose")} value={recipient} onChange={(e) => set(e.target.value)}>
        <option value="">{t("memberRoles.choose")}</option>
        {data.people.map((x) => (
          <option value={x.id} key={x.id}>
            {x.name} · {x.id.slice(-6)}
            {agent.shared.includes(x.id) ? " ✓" : ""}
          </option>
        ))}
      </select>
      <button
        disabled={!recipient || locked}
        onClick={() => void act({ op: shared ? "unshare" : "share", personId: recipient, agentId: agent.id })}
      >
        {t(locked ? "memberRoles.granted" : shared ? "memberRoles.unlink" : "memberRoles.link")}
      </button>
    </div>
  );
}
function WorkspaceTools({ data, act }: { data: Workspace; act: Action }) {
  const t = useT();
  const can = (k: Permission) => data.role.permissions.includes(k);
  const roster = new Map([...data.managed, ...data.agents].map((x) => [x.id, x.name]));
  const [open, setOpen] = useState<string>("");
  const actions = (
    [
      ["room", "memberRoles.newRoom"],
      ["hire", "memberRoles.internal"],
      ["external", "memberRoles.connect"],
    ] as const
  ).filter(([k]) => can(k));
  return (
    <>
      <div className="mr-flex">
        <strong>{roleName(data.role, t)}</strong>
        <button onClick={() => window.location.reload()}>{t("memberRoles.reload")}</button>
      </div>
      <p>{t(data.writable ? "memberRoles.personal" : "memberRoles.readonly")}</p>
      {data.writable && (
        <>
          <div className="mr-flex">
            {actions.map(([k, title]) => (
              <button className={open === k ? "mr-main primary" : ""} key={k} onClick={() => setOpen(k === open ? "" : k)}>
                {t(title)}
              </button>
            ))}
          </div>
          {open && (
            <form
              key={open}
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const name = String(f.get("name") || "").trim();
                const ok =
                  open === "hire"
                    ? await act({ name, reportsTo: "me" }, "/api/org/agents")
                    : await act(open === "room" ? { op: open, title: name, agentIds: f.getAll("agent") } : { op: open, name });
                if (ok) setOpen("");
              }}
            >
              <section>
                <label>
                  {t(open === "room" ? "memberRoles.roomName" : "memberRoles.agent")}
                  <input name="name" required maxLength={40} />
                </label>
                {open === "room" && (
                  <>
                    <p>{t("memberRoles.split")}</p>
                    <div className="mr-grid">
                      {Array.from(roster, ([id, name]) => (
                        <label key={id} className="mr-check">
                          <input type="checkbox" name="agent" value={id} />
                          {name}
                        </label>
                      ))}
                    </div>
                  </>
                )}
                {open === "hire" && <p>{t("memberRoles.creationNote")}</p>}
                <button className="mr-main primary">{t("memberRoles.create")}</button>
              </section>
            </form>
          )}
          {data.managed.length > 0 && (
            <details>
              <summary>{t("memberRoles.manage")}</summary>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const f = new FormData(form);
                  if (
                    await act(
                      { description: f.get("description") },
                      "/api/org/agents/" + encodeURIComponent(String(f.get("id"))),
                      "PATCH",
                    )
                  )
                    form.reset();
                }}
              >
                <select name="id" required aria-label={t("memberRoles.prompt")}>
                  <option value="">{t("memberRoles.prompt")}</option>
                  {data.managed.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
                <label>
                  {t("memberRoles.description")}
                  <textarea required name="description" />
                </label>
                <button>{t("memberRoles.apply")}</button>
              </form>
            </details>
          )}
          {!data.role.permissions.length && <p>{t("memberRoles.noActions")}</p>}
          {(can("own") || can("share")) && (
            <>
              <h3>
                {t("memberRoles.agents")} · {data.agents.length}
              </h3>
              {!data.agents.length && <p>{t("memberRoles.noAgents")}</p>}
              {can("share") && data.agents.length > 0 && <p>{t("memberRoles.directNote")}</p>}
              {data.agents.map((a) => (
                <section key={a.id}>
                  <div className="mr-flex">
                    <strong>{a.name}</strong>
                    {a.external && can("own") && (
                      <>
                        {can("external") && (
                          <button
                            onClick={() => {
                              if (window.confirm(t("memberRoles.warn"))) void act({ op: "rotate", agentId: a.id });
                            }}
                          >
                            {t("memberRoles.issue")}
                          </button>
                        )}
                        <button
                          onClick={() => {
                            if (window.confirm(t("memberRoles.warn"))) void act({ op: "revoke", agentId: a.id });
                          }}
                        >
                          {t("memberRoles.revoke")}
                        </button>
                      </>
                    )}
                  </div>
                  {can("share") && <Sharing data={data} agent={a} act={act} />}
                </section>
              ))}
            </>
          )}
        </>
      )}
    </>
  );
}
export function MemberRoles({ api, mode, onClose }: { api: Api; mode: "admin" | "member"; onClose: () => void }) {
  const t = useT(),
    ref = useRef<HTMLDialogElement>(null);
  const [data, set] = useState<Policy | Workspace>();
  const [connection, show] = useState<Connection>();
  const [busy, wait] = useState(false);
  const [message, note] = useState<TKey>();
  const [failed, fail] = useState(false);
  function error(e: unknown) {
    const code = e instanceof ApiError ? e.code : "";
    fail(true);
    note(
      code === "in_use"
        ? "memberRoles.inUse"
        : code === "stale"
          ? "memberRoles.stale"
          : code === "invalid"
            ? "memberRoles.invalid"
            : code === "name_taken"
              ? "memberRoles.busyName"
              : code?.includes("provider")
                ? "memberRoles.provider"
                : "memberRoles.err",
    );
  }
  async function load() {
    wait(true);
    fail(false);
    note(undefined);
    try {
      set(await api.roleTools<Policy | Workspace>());
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    void load();
    return () => node.close();
  }, [api]);
  const act: Action = async (body, path, method) => {
    if (busy) return false;
    wait(true);
    fail(false);
    note(undefined);
    try {
      if (data && "version" in data) body["version"] = data.version;
      const result = await api.roleTools<Policy | Connection | { ok: boolean }>(body, path, method);
      if ("token" in result) show(result);
      if ("version" in result) set(result);
      else set(await api.roleTools<Workspace>());
      note(mode === "admin" ? "memberRoles.saved" : "memberRoles.done");
      return true;
    } catch (e) {
      error(e);
      return false;
    } finally {
      wait(false);
    }
  };
  function close() {
    if (connection) {
      note("memberRoles.tokenHidden");
      return;
    }
    if (!busy) onClose();
  }
  return (
    <dialog
      className="member-roles"
      ref={ref}
      aria-labelledby="mr-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id="mr-title">{t(mode === "admin" ? "memberRoles.admin" : "memberRoles.member")}</h2>
        {!connection && (
          <>
            <button disabled={busy} onClick={() => void load()}>
              {t("memberRoles.refresh")}
            </button>
            <button disabled={busy} onClick={close} aria-label={t("memberRoles.close")}>
              ×
            </button>
          </>
        )}
      </header>
      {message && (
        <div role="status" className={failed ? "mr-error" : "mr-note"}>
          {t(message)}
        </div>
      )}
      {connection ? (
        <section>
          <p>{t("memberRoles.token")}</p>
          <textarea readOnly aria-label={t("memberRoles.token")} value={JSON.stringify(connection, null, 2)} rows={6} />
          <div className="mr-flex">
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(JSON.stringify(connection, null, 2))
                  .then(() => note("memberRoles.copied"))
                  .catch(error)
              }
            >
              {t("memberRoles.copy")}
            </button>
            <button
              className="mr-main primary"
              onClick={() => {
                show(undefined);
                note(undefined);
              }}
            >
              {t("memberRoles.ack")}
            </button>
          </div>
        </section>
      ) : (
        <fieldset disabled={busy} aria-busy={busy}>
          {data ? (
            "version" in data ? (
              <Admin policy={data} act={act} />
            ) : (
              <WorkspaceTools data={data} act={act} />
            )
          ) : busy ? (
            <p>{t("memberRoles.working")}</p>
          ) : null}
        </fieldset>
      )}
    </dialog>
  );
}
