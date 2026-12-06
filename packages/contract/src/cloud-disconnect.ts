// Disconnect from the Automapal cloud (C1). DELETE /api/cloud, the owner only, with two-step sign-in and the CSRF token.
//
// Order, all before the answer: (1) the tunnel closes, (2) the registration, the name and any pending claim are cleared, so every
// cloud sign-in token is refused from then on, even one already issued, (3) every sign-in made through the public address ends
// (local sign-ins stay), (4) a signed delete goes to the cloud. Steps 1 to 3 cut off outside access whatever the cloud answers.
// `cloud: "pending"`: the cloud has not confirmed yet; the instance keeps trying (also after a restart) and Connect waits for it.
//
// Refusals: 403 `twofa_required`; 409 `not_registered` (nothing to disconnect); 409 `public_fixed` (a fixed public address is not
// a cloud name).

export type CloudDisconnectResult = { readonly disconnected: true; readonly cloud: "deleted" | "pending" };
export type CloudDisconnectError = "twofa_required" | "not_registered" | "public_fixed";
