// #671 (owner, over the home-network address): an owner-power button there was greyed out, or failed with "That didn't work",
// and nothing said why. This says both halves next to the button: why it can't be done here (lan_owner_power) and what to do
// instead (open the local address on the computer itself). Give the button aria-describedby={id}, so a screen reader reads the
// reason with the button. Author: [automapal-orcie-fe-3].
import { LAN_REFUSAL_TEXT, localHintText } from "./notEncrypted";
import { useT } from "./i18n";

export function LanPowerNote({ id, testId, role }: { id?: string; testId: string;
  /** "alert" when it answers a click that just failed; none when it is said up front. */ role?: "alert" }) {
  useT(); // re-render on a language switch
  return (
    <div className="lan-power-note" id={id} data-testid={testId} role={role}>
      <p className={role ? "error" : "admin-sub"} data-testid={`${testId}-why`}>{LAN_REFUSAL_TEXT.lan_owner_power}</p>
      <p className="admin-sub" data-testid={`${testId}-hint`}>{localHintText()}</p>
    </div>
  );
}
