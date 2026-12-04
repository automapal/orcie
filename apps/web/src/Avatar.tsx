import type { UiStatus } from "./status";

const HUES = 12;
// A stable colour per name: each agent keeps the same colour everywhere. Colours come from a fixed
// set of CSS classes, so nothing sets a style at runtime (the CSP allows no inline styles).
export function hueOf(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % HUES;
}

export function StatusDot({ status }: { status: UiStatus }) {
  return <span className={`dot dot-${status}`} data-testid="status-dot" data-status={status} aria-label={status} />;
}

export function Avatar({ name, status, size = "md" }: { name: string; status?: UiStatus | undefined; size?: "sm" | "md" }) {
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span className={`avatar avatar-${size} hue-${hueOf(name)}`} data-testid="avatar" aria-hidden="true">
      {initial}
      {status ? <StatusDot status={status} /> : null}
    </span>
  );
}
