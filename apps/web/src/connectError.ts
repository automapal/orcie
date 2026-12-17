// D140: why a cloud Connect didn't finish, in the person's language. The contract keeps the codes (and an English
// connectErrorText for the CLI); the web reads each code's line from the catalog, never server text. Author: automapal-frontend-dev.
import { CONNECT_ERROR_CODES } from "./contract";
import { t, type TKey } from "./i18n";

const known = (code: string): boolean => (CONNECT_ERROR_CODES as readonly string[]).includes(code);

export function connectErrorLine(code: string | undefined): string {
  if (!code) return "";
  return t(known(code) ? (`cloud.connectError.${code}` as TKey) : "cloud.connectError.other");
}
