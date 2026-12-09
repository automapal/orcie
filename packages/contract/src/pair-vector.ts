// D98 shared test vector for the pairing check code (docs/ARCHITECTURE.md D98). Every Orcie computes the code itself, so two versions
// must agree byte for byte; the server's pairing-code.ts checks itself against this. Fixed inputs, so these keys are public and worthless.
// Keys and nonces are base64url of raw bytes (keys 32 bytes, nonces 16 bytes).
export const PAIR_VECTOR = {
  nameA: "alpha",
  nameB: "beta",
  keyA: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
  keyB: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
  nonceA: "AwMDAwMDAwMDAwMDAwMDAw",
  nonceB: "BAQEBAQEBAQEBAQEBAQEBA",
  commit: "UCAJGxtHAK4IlIPWuGIVz3tuoOYSOnix8KtL8653gD8",
  transcriptHash: "Gi6-5mTY5BpYzTkmAZnW2LAgJzDu1bFrVg4BTsVPU8Q",
  code: "271142",
} as const;
