// Shared test vector for the sealed signing keys (docs/design/cloud-connect.md, "Key upload"). The cloud's seal.ts and the Mac's
// cloud-root.mjs both check themselves against it, byte for byte. Fixed inputs, so these keys are public and worthless.
// Raw 32-byte X25519 private keys and the Ed25519 seed are base64url; the PKCS#8 wrapper is added by the code under test.
export const SEAL_VECTOR = {
  "wrappingPrivateSeed": "ERERERERERERERERERERERERERERERERERERERERERE",
  "ephemeralPrivateSeed": "IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI",
  "seed": "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM",
  "nonce": "RERERERERERERERE",
  "kid": "vector-key-1",
  "exp": 1800604800,
  "sealed": {
    "v": 1,
    "wkid": "0Zvz8IJ4LIe3g_5xNGmK7w",
    "epk": "D6poTtKIZ7l_Smot7l34zpdOdrcBjj8iocTPJnhXDyA",
    "nonce": "RERERERERERERERE",
    "ct": "mbTtsa3Jk4Wzj4YF6peFUG0VZF_Q9v-hTvMrv2C-3y0WhWCF5t4GCUYBkaA_hsyU"
  }
} as const;
