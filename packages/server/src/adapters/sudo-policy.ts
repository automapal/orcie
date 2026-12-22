// D71: the sudo switch's label and the capabilities added back after `--cap-drop ALL`. A leaf module with no imports, so the
// e2e container check (packages/e2e/tests/containers.spec.ts) reads the same set the server applies instead of a copy.
/** D71: "1" on an agent container made with sudo, "0" without; a change (or no label) recreates it. */
export const SUDO_LABEL = "com.automapal.orcie.sudo";
export const SUDO_CAPS = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID", "KILL"] as const;
