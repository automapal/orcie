// #671 (owner, over the home-network address): an owner-power button there was greyed out, or failed with "That didn't work",
// and nothing said why. This says both halves next to the button: why it can't be done here (lan_owner_power) and what to do
// instead (open the local address on the computer itself). Give the button aria-describedby={id}, so a screen reader reads the
// reason with the button. Author: [automapal-orcie-fe-3].
import { LAN_REFUSAL_TEXT, LOCAL_URL, STATUS_CMD } from "./notEncrypted";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { serverForm } from "./commands";

/** #274 [automapal-orcie-frontend]: the hint with the address and the commands as code marked lang="en", so a Chinese voice
 *  reads `orcie status` and http://localhost:8088 as written instead of spelling them in Chinese. Its text is
 *  localHintText(), word for word. */
function LocalHint() {
  const code = (c: string) => <code lang="en">{c}</code>;
  const cmd = rich(t("cmd.both"), { cmd: code(STATUS_CMD), sudo: code(serverForm(STATUS_CMD)) });
  return <>{rich(t("settings.lan.localHint"), { url: code(LOCAL_URL), cmd: <>{cmd}</> })}</>;
}

export function LanPowerNote({ id, testId, role }: { id?: string; testId: string;
  /** "alert" when it answers a click that just failed; none when it is said up front. */ role?: "alert" }) {
  useT(); // re-render on a language switch
  return (
    <div className="lan-power-note" id={id} data-testid={testId} role={role}>
      <p className={role ? "error" : "admin-sub"} data-testid={`${testId}-why`}>{LAN_REFUSAL_TEXT.lan_owner_power}</p>
      <p className="admin-sub" data-testid={`${testId}-hint`}><LocalHint /></p>
    </div>
  );
}
