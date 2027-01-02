// Line icons for the web client (L1, visual parity). Shapes adapted under D38 from the earlier Orcie web/index.html sprite.
// Plain SVG in JSX: no inline styles; size and stroke come from the .ic class.
import type { ReactElement } from "react";

const P: Readonly<Record<string, ReactElement>> = {
  org: <><rect x="9" y="3" width="6" height="5" rx="1" /><rect x="2.5" y="16" width="6" height="5" rx="1" /><rect x="15.5" y="16" width="6" height="5" rx="1" /><path d="M12 8v4M5.5 16v-4h13v4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  home: <path d="M4 11l8-6.5 8 6.5M6.5 9.5V19.5h4v-5h3v5h4V9.5" />,
  caret: <path d="M7 14l5-5 5 5" />,
  tool: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M8 10l2.5 2L8 14M13 14.5h3.5" /></>,
  bell: <path d="M6 9a6 6 0 0112 0c0 5 2 6 2 6H4s2-1 2-6M10 19a2 2 0 004 0" />,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M14 9l2 2" /></>,
  pause: <path d="M9 5v14M15 5v14" />,
  play: <path d="M8 5l11 7-11 7z" />,
  people: <><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 5.5a3 3 0 010 5.6M18 14.3c1.9.7 3 2.5 3 5.7" /></>,
  signout: <path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" />,
  palette: <><path d="M12 3a9 9 0 100 18c1.3 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 004-4c0-4-4-7.8-9-7.8z" /><circle cx="7.5" cy="11" r="1" /><circle cx="10" cy="7.5" r="1" /><circle cx="14.5" cy="7.5" r="1" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  person: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7" /></>,
  shield: <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />,
  more: <><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" /></>,
  browser: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M3 9h18M6.5 6.8h.01M9 6.8h.01" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M7.5 10l3 2-3 2M12.5 14.5h4" /></>,
  file: <path d="M6 3h8l4 4v14H6zM14 3v4h4" />,
  pencil: <path d="M4 20l4.5-1 10-10-3.5-3.5-10 10zM15 5.5L18.5 9" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  think: <><path d="M12 4a6 6 0 00-3.5 10.9c.5.4.8 1 .8 1.6V17h5.4v-.5c0-.6.3-1.2.8-1.6A6 6 0 0012 4z" /><path d="M9.5 20h5" /></>,
  expand: <path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5" />,
  shrink: <path d="M20 10h-6V4M4 14h6v6M14 10l6.5-6.5M10 14l-6.5 6.5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
};

export type IconName = keyof typeof P;

export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{P[name]}</svg>;
}

/** The Orcie mark: three orcas in a loop, the team always moving (owner pick 2027-01-02, option B1 "Sky"; same as site/brand/orcie-mark.svg). [automapal-commander] */
export function Logo() {
  return <svg className="logo" viewBox="0 0 128 128" aria-hidden="true" focusable="false"><circle cx="64" cy="64" r="64" fill="#4f7df0" /><circle cx="64" cy="64" r="58" fill="#e4eeff" /><g transform="translate(64 64) rotate(-90) translate(30 0) rotate(90)"><path d="M-16 0 L-27 -8 C-28 -4 -27 -1 -24 0 C-27 1 -28 4 -27 8 Z" fill="#141a2a" /><path d="M-3 -9 C-3 -16 -7 -20 -12 -24 C-4 -22 4 -17 6 -10 Z" fill="#141a2a" /><path d="M-19 0 C-19 -9 -4 -12 8 -11 C18 -10 25 -4 25 1 C25 7 16 10 6 10 C-6 10 -15 6 -19 0 Z" fill="#141a2a" /><path d="M-15 3 C-5 6 10 6.5 24.5 2 C23.5 7.5 16 10 6 10 C-5 10 -12 7 -15 3 Z" fill="#ffffff" stroke="#141a2a" strokeWidth="1.6" strokeLinejoin="round" /><ellipse cx="14" cy="-3" rx="4.6" ry="2.4" fill="#ffffff" /></g><g transform="translate(64 64) rotate(30) translate(30 0) rotate(90)"><path d="M-16 0 L-27 -8 C-28 -4 -27 -1 -24 0 C-27 1 -28 4 -27 8 Z" fill="#141a2a" /><path d="M-3 -9 C-3 -16 -7 -20 -12 -24 C-4 -22 4 -17 6 -10 Z" fill="#141a2a" /><path d="M-19 0 C-19 -9 -4 -12 8 -11 C18 -10 25 -4 25 1 C25 7 16 10 6 10 C-6 10 -15 6 -19 0 Z" fill="#141a2a" /><path d="M-15 3 C-5 6 10 6.5 24.5 2 C23.5 7.5 16 10 6 10 C-5 10 -12 7 -15 3 Z" fill="#ffffff" stroke="#141a2a" strokeWidth="1.6" strokeLinejoin="round" /><ellipse cx="14" cy="-3" rx="4.6" ry="2.4" fill="#ffffff" /></g><g transform="translate(64 64) rotate(150) translate(30 0) rotate(90)"><path d="M-16 0 L-27 -8 C-28 -4 -27 -1 -24 0 C-27 1 -28 4 -27 8 Z" fill="#141a2a" /><path d="M-3 -9 C-3 -16 -7 -20 -12 -24 C-4 -22 4 -17 6 -10 Z" fill="#141a2a" /><path d="M-19 0 C-19 -9 -4 -12 8 -11 C18 -10 25 -4 25 1 C25 7 16 10 6 10 C-6 10 -15 6 -19 0 Z" fill="#141a2a" /><path d="M-15 3 C-5 6 10 6.5 24.5 2 C23.5 7.5 16 10 6 10 C-5 10 -12 7 -15 3 Z" fill="#ffffff" stroke="#141a2a" strokeWidth="1.6" strokeLinejoin="round" /><ellipse cx="14" cy="-3" rx="4.6" ry="2.4" fill="#ffffff" /></g></svg>;
}

/** Simple local marks for the AI providers (no remote fetch, #473). They are plain shapes of our own, drawn in the text colour. */
const MARKS: Readonly<Record<string, ReactElement>> = {
  claude: <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />,
  openai: <><path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z" /><path d="M12 8l3.5 2v4L12 16l-3.5-2v-4z" /></>,
  gemini: <path d="M12 3c.6 5.2 3.8 8.4 9 9-5.2.6-8.4 3.8-9 9-.6-5.2-3.8-8.4-9-9 5.2-.6 8.4-3.8 9-9z" />,
  deepseek: <><path d="M3.5 13c2-4.5 6-6.5 10-5.5 2.8.7 4.8 2.7 5.5 5.5-2 0-3 1-4 2.5-1.5 2-4 2.5-6.5 1.5-2.5-1-4-2-5-4z" /><circle cx="15.5" cy="11.2" r=".7" fill="currentColor" stroke="none" /></>,
  openrouter: <path d="M3 12h5c3 0 3-6 7-6h3M3 12h5c3 0 3 6 7 6h3M16 3.5L19 6l-3 2.5M16 15.5l3 2.5-3 2.5" />,
};

/** A provider's mark in a round badge. A provider with no mark of its own gets its first letter (a neutral mark). */
export function ProviderIcon({ id, name }: { id: string; name: string }) {
  const mark = MARKS[id];
  return (
    <span className="provider-icon" data-testid={`provider-icon-${id}`} data-mark={mark ? id : "letter"} aria-hidden="true">
      {mark
        ? <svg className="ic" viewBox="0 0 24 24" focusable="false">{mark}</svg>
        : <span className="provider-letter">{(Array.from(name.trim())[0] ?? "?").toUpperCase()}</span>}
    </span>
  );
}
