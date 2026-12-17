// D141, `orcie 2fa enroll`: two-step sign-in set up at the machine's own terminal, for a server with no screen where the LAN refuses
// enrolling (the secret would cross plain http) and a setup code is for the public address only. The secret goes from the server to this
// terminal over the loopback socket with the service token and nowhere else. The logic lives here, with its I/O passed in, so a test
// can drive it; twofa-enroll.ts is the thin script around it.
import qrcode from "qrcode-generator";

export interface EnrollIo {
  /** POST to the local server with the service token; a body for the confirm step. */
  post(path: "/api/2fa/local-enroll" | "/api/2fa/local-confirm", body?: unknown): Promise<{ status: number; json: unknown }>;
  /** Asks for a line of input in the terminal (echoed: a 6-digit code is no secret once it has been used). */
  ask(question: string): Promise<string | undefined>;
  log(line: string): void;
}

/** The otpauth link as terminal text, two modules per character with half blocks so it fits 80 columns (about 40 wide). Drawn for a dark
 * terminal (light modules are the bright blocks); phone scanners read it either way round, and the secret below it is the fallback. */
export function qrText(uri: string): string {
  const qr = qrcode(0, "M");
  qr.addData(uri); qr.make();
  return qr.createASCII(1, 2);
}

const MAX_TRIES = 3;

/** Returns the process exit code. */
export async function runEnroll(io: EnrollIo): Promise<number> {
  const start = await io.post("/api/2fa/local-enroll");
  if (start.status === 409) { io.log("Two-step sign-in is already set up. To start over, run `orcie 2fa-reset` first."); return 1; }
  const s = start.json as { secret?: unknown; otpauthUri?: unknown } | undefined;
  if (start.status !== 200 || typeof s?.secret !== "string" || typeof s.otpauthUri !== "string") { io.log(`The server refused (${start.status}). Is it the instance that uses this data folder?`); return 1; }
  io.log("Scan this with an authenticator app (Google Authenticator, Authy, 1Password…):\n");
  io.log(qrText(s.otpauthUri));
  io.log(`\nOr type this secret into the app by hand: ${s.secret}`);
  io.log("The secret was sent to this terminal only; it never crossed the network.\n");
  for (let i = 0; i < MAX_TRIES; i++) {
    const code = ((await io.ask("Enter the 6-digit code the app shows: ")) ?? "").replace(/\s+/g, "");
    if (code === "") { io.log("No code entered; nothing was saved. Run `orcie 2fa enroll` again."); return 1; }
    const r = await io.post("/api/2fa/local-confirm", { code });
    const j = r.json as { recoveryCodes?: unknown; error?: unknown } | undefined;
    if (r.status === 200 && Array.isArray(j?.recoveryCodes)) {
      io.log("\nTwo-step sign-in is on. You were signed out everywhere else.");
      io.log("Recovery codes (each works once; keep them somewhere safe, they are shown only now):");
      for (const c of j.recoveryCodes) io.log(`  ${String(c)}`);
      return 0;
    }
    if (r.status === 429 || j?.error === "too_many_attempts") { io.log("Too many wrong codes. Wait a few minutes, then run `orcie 2fa enroll` again."); return 1; }
    if (r.status === 409) { io.log("Two-step sign-in is already set up."); return 1; }
    if (j?.error !== "bad_code") { io.log(`The server refused (${r.status}${typeof j?.error === "string" ? `, ${j.error}` : ""}).`); return 1; }
    io.log(i + 1 < MAX_TRIES ? "That code didn't match. Check the app's clock is right, wait for the next code and try again." : "That code didn't match.");
  }
  io.log("Nothing was turned on. Run `orcie 2fa enroll` to try again.");
  return 1;
}
