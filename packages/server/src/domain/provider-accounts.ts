import { isValidId } from "@orcie/contract";

/** #474: the account every provider's existing login became. Its credential keeps the provider's own name, so the migration moves no file. */
export const DEFAULT_ACCOUNT_ID = "default";

/** The credential name for an account: the provider's own for 'default', else `<provider>--<account>` (still an id). */
export function accountCredentialName(providerId: string, accountId: string): string {
  const name = accountId === DEFAULT_ACCOUNT_ID ? providerId : `${providerId}--${accountId}`;
  if (!isValidId(name)) throw new Error("invalid credential name");
  return name;
}
