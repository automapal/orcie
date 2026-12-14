// D107 (Author: automapal-frontend-dev): Settings → Remote access, read-only. The tailnet name Orcie answers on, the loopback port
// `tailscale serve` forwards to, and whether serve still points there. The CLI turns it on and off; this page only shows it.
import { useEffect, useState } from "react";
import { SignedOutError, type Api, type TailscaleStatus } from "./api";

export const REMOTE_TEXT = {
  title: "Remote access",
  intro: "Reach Orcie from your other devices over Tailscale, inside your tailnet only. Everyone there signs in as a remote visitor, with the two-step code.",
  off: "The Tailscale address is off. To turn it on, run this on this computer, then restart Orcie:",
  onCmd: "orcie public tailscale on",
  address: "Address",
  listener: "Listener",
  serve: {
    ours: "Tailscale serve points at Orcie.",
    none: "Tailscale serve no longer points at Orcie. Run this on this computer again:",
    funnel: "Port 443 of this name is open to the internet with Tailscale Funnel. Orcie only uses serve: turn Funnel off on this computer:",
    other: "Port 443 of this name serves something else now. `tailscale serve status` on this computer shows what.",
    unknown: "Orcie couldn't check Tailscale from here. Run this on this computer to check:",
  },
  cmd: { none: "orcie public tailscale on", funnel: "tailscale funnel --https=443 off", unknown: "orcie public tailscale status" } as Partial<Record<TailscaleStatus["serve"], string>>,
  signin: "To sign in there as the owner, get a one-time link on this computer:",
  linkCmd: "orcie public tailscale link",
  failed: "Remote access couldn't be loaded. Try again.",
} as const;

export function RemoteAccessSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const [v, setV] = useState<TailscaleStatus | { on: false } | undefined | null>(null); // null: loading; undefined: failed
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.tailscaleStatus()).then((x) => { if (live) setV(x); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setV(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  const cmd = (text: string, id: string) => <code className="admin-code" data-testid={id}>{text}</code>;
  return (
    <section className="remote-access" data-testid="remote-access" aria-labelledby="remote-access-title">
      <h2 id="remote-access-title">{REMOTE_TEXT.title}</h2>
      <p className="admin-sub">{REMOTE_TEXT.intro}</p>
      {v === null ? <p className="admin-sub" data-testid="remote-access-loading">Loading…</p>
        : v === undefined ? <p className="error" role="alert" data-testid="remote-access-error">{REMOTE_TEXT.failed}</p>
        : !v.on ? (
          <div data-testid="remote-access-off">
            <p>{REMOTE_TEXT.off}</p>
            {cmd(REMOTE_TEXT.onCmd, "remote-access-cmd")}
          </div>
        ) : (
          <div data-testid="remote-access-on">
            <dl className="remote-access-facts">
              <dt>{REMOTE_TEXT.address}</dt>
              <dd><a href={`https://${v.name}`} target="_blank" rel="noopener noreferrer" data-testid="remote-access-name">{`https://${v.name}`}</a></dd>
              <dt>{REMOTE_TEXT.listener}</dt>
              <dd data-testid="remote-access-port">{`127.0.0.1:${v.port}`}</dd>
            </dl>
            <p className={v.serve === "ours" ? "admin-ok" : v.serve === "unknown" ? "admin-sub" : "error"} data-testid="remote-access-serve" data-serve={v.serve}>{REMOTE_TEXT.serve[v.serve]}</p>
            {REMOTE_TEXT.cmd[v.serve] ? cmd(REMOTE_TEXT.cmd[v.serve]!, "remote-access-cmd") : null}
            <p>{REMOTE_TEXT.signin}</p>
            {cmd(REMOTE_TEXT.linkCmd, "remote-access-link-cmd")}
          </div>
        )}
    </section>
  );
}
