const closed = (raw, allowed) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        return undefined;
    return Object.keys(raw).every((k) => allowed.includes(k)) ? raw : undefined;
};
/**
 * A login address the egress rule can pin to (D37): https only, a host, and no user-info part, since
 * "https://login.example@evil.example/" would show one host and reach another. Port and path are allowed.
 */
export function vaultUrlOk(v) {
    // The contract's pattern first (a non-empty host part with no "@"), then a real parse; both must agree.
    if (typeof v !== "string" || v.length > 2048 || /[\s\0]/.test(v) || !/^https:\/\/[^\s/@?#]{1,253}(\/.*)?$/.test(v))
        return false;
    let u;
    try {
        u = new URL(v);
    }
    catch {
        return false;
    }
    return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "";
}
/** POST /api/vault: {service, account, secret, url?}. */
export function parseVaultCreate(raw) {
    const b = closed(raw, ["service", "account", "secret", "url"]);
    if (!b || typeof b["service"] !== "string" || typeof b["account"] !== "string" || typeof b["secret"] !== "string")
        return { ok: false };
    if (b["url"] !== undefined && !vaultUrlOk(b["url"]))
        return { ok: false };
    return { ok: true, value: { service: b["service"], account: b["account"], secret: b["secret"], ...(b["url"] !== undefined ? { url: b["url"] } : {}) } };
}
/** PATCH /api/vault/:id: any of {account, secret, url}; url "" clears it. At least one field. */
export function parseVaultUpdate(raw) {
    const b = closed(raw, ["account", "secret", "url"]);
    if (!b || Object.keys(b).length === 0)
        return { ok: false };
    for (const k of ["account", "secret", "url"])
        if (b[k] !== undefined && typeof b[k] !== "string")
            return { ok: false };
    if (typeof b["url"] === "string" && b["url"] !== "" && !vaultUrlOk(b["url"]))
        return { ok: false };
    const value = {};
    if (b["account"] !== undefined)
        value.account = b["account"];
    if (b["secret"] !== undefined)
        value.secret = b["secret"];
    if (b["url"] !== undefined)
        value.url = b["url"];
    return { ok: true, value };
}
/** PUT /api/vault/:id/grants: {agentIds}, the full list. */
export function parseVaultGrants(raw) {
    const b = closed(raw, ["agentIds"]);
    const ids = b?.["agentIds"];
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((x) => typeof x !== "string"))
        return { ok: false };
    return { ok: true, value: [...new Set(ids)] };
}
