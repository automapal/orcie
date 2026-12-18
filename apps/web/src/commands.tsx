// The `orcie` commands the web prints, in the form that works where they are typed. On a Linux server install every command
// runs as `sudo orcie …`: the launcher re-runs it as the service user and refuses it without sudo ("use sudo orcie <cmd>").
// On a Mac (or any desktop install) the same command runs without sudo, and sudo would run it as root against the wrong data
// folder. So a command is shown in both forms, with the server one marked. test/server-commands.test.ts lists every command the
// web shows and fails on one that isn't checked. Author: automapal-orcie-frontend.
import type { ReactNode } from "react";
import { t, type TKey } from "./i18n";
import { rich } from "./i18n/rich";

/** The server form of a command: the same words after `sudo`. */
export const serverForm = (cmd: string): string => `sudo ${cmd}`;
/** "orcie doctor (on a server install: sudo orcie doctor)" as plain text, in the current language. */
export const bothText = (cmd: string): string => t("cmd.both", { cmd, sudo: serverForm(cmd) });
/** The same with each command as code. `tr` is the component's useT(), so it follows a language change. */
export function bothNodes(tr: (k: TKey, v?: Record<string, string | number>) => string, cmd: string): ReactNode[] {
  return rich(tr("cmd.both"), { cmd: <code>{cmd}</code>, sudo: <code>{serverForm(cmd)}</code> });
}
