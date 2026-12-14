// D97(a): the certificate this instance serves for its own name, if it has an active one. It lives beside the instance's TLS key (the
// folder of server.key), is read each time it is asked (so a renewal is picked up), and counts only when it matches that key. Nothing
// here makes a certificate: that is the cloud's order (slice 3). Until then there is none, and so no `passthrough`.
// Author: automapal-backend-dev-2.
import { X509Certificate, createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultKeyPath } from "./server-key.js";
import { TLS_KEY_FILE } from "./instance-tls-key.js";

export const TLS_CERT_FILE = "instance-tls.crt";
export const defaultTlsDir = (env: NodeJS.ProcessEnv = process.env): string => dirname(defaultKeyPath(env));

/** The source `openTunnel` takes: the certificate and key, or undefined when there is none, it doesn't match the key, or it isn't valid now. */
export function instanceCertSource(dir: string = defaultTlsDir(), now: () => Date = () => new Date()): () => { cert: string; key: string } | undefined {
  return () => {
    try {
      const cert = readFileSync(join(dir, TLS_CERT_FILE), "utf8");
      const key = readFileSync(join(dir, TLS_KEY_FILE), "utf8");
      const x = new X509Certificate(cert);
      if (!x.checkPrivateKey(createPrivateKey(key))) return undefined;
      const t = now().getTime();
      if (t < new Date(x.validFrom).getTime() || t >= new Date(x.validTo).getTime()) return undefined;
      return { cert, key };
    } catch { return undefined; }
  };
}
