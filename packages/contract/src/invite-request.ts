// D98: how an instance signs a request to the cloud's invite mailbox. One pure description shared by the instance's client and the
// cloud's verifier, so the two cannot drift. The signature is made with the instance's Ed25519 key over `inviteRequestMessage`.

export const INVITE_SIGN_DOMAIN = "orcie-d98-invites\n";
export const INVITE_REQUEST_SKEW_S = 30;

export interface InviteRequestParts {
  readonly method: string;
  /** The path only, no query: `/api/v1/invites`, `/api/v1/mailbox`, `/api/v1/invites/<id>/decline`. */
  readonly path: string;
  /** Seconds since the epoch. */
  readonly iat: number | string;
  /** 16 to 128 characters of base64url, used once. */
  readonly nonce: string;
  /** The exact bytes of the request body (empty for GET and DELETE). */
  readonly body: Uint8Array;
}

/** The bytes the instance key signs. */
export function inviteRequestMessage(p: InviteRequestParts): Uint8Array {
  const head = new TextEncoder().encode(`${INVITE_SIGN_DOMAIN}${p.method}\n${p.path}\n${p.iat}\n${p.nonce}\n`);
  const out = new Uint8Array(head.length + p.body.length);
  out.set(head, 0);
  out.set(p.body, head.length);
  return out;
}

/** The four headers a signed request carries. `signature` is the base64url Ed25519 signature over `inviteRequestMessage`. */
export function inviteRequestHeaders(instanceId: string, p: Pick<InviteRequestParts, "iat" | "nonce">, signature: string): Record<string, string> {
  return { "orcie-instance-id": instanceId, "orcie-iat": String(p.iat), "orcie-nonce": p.nonce, "orcie-instance-signature": signature };
}
