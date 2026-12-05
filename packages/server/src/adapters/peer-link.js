// Direct peer links between instances (C2, D44): the peer listener, the dialer, frames, the pairing proof, key pinning, confirm
// and cut. Node's TLS 1.3 with mutual authentication; each side presents a self-signed certificate for its Ed25519 key and
// compares the other side's whole key with the one it pinned before any frame is read. No certificate authority, no session
// tickets or resumption.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants as cryptoConstants } from "node:crypto";
import tls from "node:tls";
import { PEER_EXPORTER_LABEL, PEER_LIMITS, decodePairingCode, encodePairingCode, fromBase64Url, isLoopbackHost, pairingFingerprint, parsePeerAddress, toBase64Url, } from "@orcie/contract";
import { allowedExternalHost } from "./http/external-api.js";
import { instanceIdOf, rawEd25519 } from "./peer-identity.js";
const fail = (status, code, error) => ({ ok: false, status, code, error });
/**
 * The other owner's name for their instance is untrusted text: compatibility-normalised, control characters, bidi overrides and
 * zero-width characters removed, spaces collapsed, at most PEER_LIMITS.nameMax; a reserved name gets " (peer)" (spec 04 section 5).
 */
export function cleanPeerName(raw) {
    let s = raw.normalize("NFKC").replace(/[\t\n\r\u2028\u2029]/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
    s = s.slice(0, PEER_LIMITS.nameMax).trim();
    if (!s)
        return "Unnamed instance";
    if (["user", "system", "owner", "orcie", "you"].includes(s.toLowerCase()))
        s = `${s} (peer)`;
    return s;
}
const TLS_COMMON = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" };
const keyOf = (s) => {
    try {
        const c = s.getPeerX509Certificate();
        if (!c || c.publicKey.asymmetricKeyType !== "ed25519")
            return undefined;
        return rawEd25519(c.publicKey);
    }
    catch {
        return undefined;
    }
};
export function createPeerLink(d) {
    const now = () => d.clock.now();
    const audit = (kind, detail) => d.audit.record({ kind, detail }, now());
    const sessions = new Map();
    const fps = new Map();
    let server;
    let bound;
    let sync = Promise.resolve();
    let stopped = false;
    const acceptTimes = []; // POST /api/peers/accept attempts, per instance (QA and lead on 118a777)
    const cutNoticeAt = new Map(); // peer id -> last audit of a cut peer that came back
    const fingerprint = async (p) => {
        let f = fps.get(p.id);
        if (!f) {
            f = await pairingFingerprint(d.identity.publicKey, p.key);
            fps.set(p.id, f);
        }
        return f;
    };
    // ---- frames ----
    function send(c, f) {
        if (c.socket.destroyed)
            return;
        const body = Buffer.from(JSON.stringify({ ...f, seq: ++c.out, ts: now().getTime() }), "utf8");
        const head = Buffer.alloc(4);
        head.writeUInt32BE(body.length);
        c.socket.write(Buffer.concat([head, body]));
    }
    function attach(socket, onFrame) {
        const c = { socket, out: 0, in: 0, buf: Buffer.alloc(0), onFrame };
        socket.on("data", (chunk) => {
            c.buf = Buffer.concat([c.buf, chunk]);
            while (c.buf.length >= 4) {
                const n = c.buf.readUInt32BE(0);
                if (n > PEER_LIMITS.frameMaxBytes) {
                    socket.destroy();
                    return;
                }
                if (c.buf.length < 4 + n)
                    break;
                const raw = c.buf.subarray(4, 4 + n);
                c.buf = c.buf.subarray(4 + n);
                let f;
                try {
                    f = JSON.parse(raw.toString("utf8"));
                }
                catch {
                    socket.destroy();
                    return;
                }
                const fr = f;
                // Strictly in order, and close to this server's clock: a replayed, reordered or delayed frame ends the connection.
                if (!fr || typeof fr !== "object" || typeof fr.t !== "string" || fr.seq !== c.in + 1 || typeof fr.ts !== "number"
                    || Math.abs(fr.ts - now().getTime()) > PEER_LIMITS.clockSkewMs) {
                    audit("peer.refused", `frame out of order or outside the time window${c.peerId ? ` from ${c.peerId}` : ""}`);
                    socket.destroy();
                    return;
                }
                c.in++;
                try {
                    c.onFrame(f);
                }
                catch {
                    socket.destroy();
                    return;
                }
            }
        });
        socket.on("error", () => undefined);
        return c;
    }
    const firstFrame = (c, ms = PEER_LIMITS.handshakeMs) => new Promise((resolve) => {
        const t = setTimeout(() => { resolve(undefined); c.socket.destroy(); }, ms);
        c.onFrame = (f) => { clearTimeout(t); resolve(f); };
        c.socket.once("close", () => { clearTimeout(t); resolve(undefined); });
    });
    // ---- an established session with a paired instance ----
    function establish(c, p) {
        const old = sessions.get(p.id);
        if (old && old !== c)
            old.socket.destroy();
        c.peerId = p.id;
        sessions.set(p.id, c);
        d.store.update(p.id, { lastSeenAt: now().toISOString() });
        c.onFrame = (f) => onSessionFrame(c, f);
        c.socket.once("close", () => { if (sessions.get(p.id) === c)
            sessions.delete(p.id); });
        const cur = d.store.peer(p.id);
        if (cur?.confirmedByMe && cur.state !== "cut")
            void fingerprint(cur).then((fp) => send(c, { t: "confirm", fingerprint: fp }));
    }
    function onSessionFrame(c, f) {
        const p = c.peerId ? d.store.peer(c.peerId) : undefined;
        if (!p || p.state === "cut") {
            c.socket.destroy();
            return;
        }
        d.store.update(p.id, { lastSeenAt: now().toISOString() });
        if (f.t === "ping") {
            send(c, { t: "pong" });
            return;
        }
        if (f.t === "pong")
            return;
        if (f.t === "cut") {
            d.store.update(p.id, { state: "cut" });
            audit("peer.cut", `the other instance cut pairing ${p.id}`);
            c.socket.destroy();
            void syncListener();
            return;
        }
        if (f.t === "confirm") {
            void fingerprint(p).then((mine) => {
                if (typeof f.fingerprint !== "string" || f.fingerprint !== mine) {
                    // Each side saw a different fingerprint: a key was changed on the way. The pairing never becomes active.
                    d.store.update(p.id, { confirmedByPeer: false });
                    audit("peer.fingerprint_mismatch", `pairing ${p.id}: the other owner confirmed a different fingerprint`);
                    return;
                }
                d.store.update(p.id, { confirmedByPeer: true });
                activate(p.id);
            });
            return;
        }
        c.socket.destroy(); // anything else is not allowed on an established session
    }
    function activate(id) {
        const p = d.store.peer(id);
        if (p && p.state === "pending_confirm" && p.confirmedByMe && p.confirmedByPeer) {
            d.store.update(id, { state: "active" });
            audit("peer.active", `pairing ${id} is active`);
        }
    }
    // ---- the listener side ----
    function onIncoming(socket) {
        const key = keyOf(socket);
        if (!key) {
            socket.destroy();
            return;
        }
        const c = attach(socket, () => undefined);
        void firstFrame(c).then((f) => {
            if (!f)
                return;
            if (f.t === "hello") {
                const p = d.store.byKey(key);
                if (!p) {
                    const gone = d.store.anyByKey(key);
                    if (gone?.state === "cut") {
                        // Cut while it was away: tell it, so it marks the pairing cut and stops dialing; audit at most once an hour.
                        send(c, { t: "refused", reason: "cut" });
                        const last = cutNoticeAt.get(gone.id) ?? 0;
                        if (Date.now() - last > 3_600_000) {
                            cutNoticeAt.set(gone.id, Date.now());
                            audit("peer.refused", `pairing ${gone.id} was cut; the other instance was told`);
                        }
                    }
                    else
                        audit("peer.refused", "a connection with a key that is not paired");
                    socket.end();
                    setTimeout(() => socket.destroy(), 500).unref();
                    return;
                }
                if (f.instanceId !== p.instanceId || f.instanceId !== instanceIdOf(key)) {
                    audit("peer.refused", `pairing ${p.id}: the instance id does not match the pinned key`);
                    socket.destroy();
                    return;
                }
                establish(c, p);
                return;
            }
            if (f.t === "bind") {
                void bind(c, key, f);
                return;
            }
            socket.destroy();
        });
    }
    async function bind(c, key, f) {
        const refuse = (reason) => { send(c, { t: "refused", reason }); c.socket.end(); setTimeout(() => c.socket.destroy(), 500).unref(); };
        const taken = typeof f.code === "string" ? d.store.takeCode(f.code, now()) : { ok: false, reason: "unknown" };
        if (!taken.ok) {
            audit("peer.refused", `a pairing attempt with a code that is ${taken.reason}`);
            refuse(taken.reason);
            void syncListener();
            return;
        }
        const code = taken.code;
        const want = createHmac("sha256", code.secret).update(c.socket.exportKeyingMaterial(32, PEER_EXPORTER_LABEL, Buffer.alloc(0))).digest();
        const got = typeof f.proof === "string" ? fromBase64Url(f.proof) : undefined;
        if (!got || got.length !== want.length || !timingSafeEqual(Buffer.from(got), want)) {
            d.store.endCode(code.id, "spoiled", now());
            audit("peer.code_spoiled", `pairing code ${code.id}: a connection sent a wrong or missing proof; the code is used up`);
            refuse("spoiled");
            void syncListener();
            return;
        }
        if (typeof f.instanceId !== "string" || f.instanceId !== instanceIdOf(key) || typeof f.name !== "string") {
            d.store.endCode(code.id, "spoiled", now());
            audit("peer.code_spoiled", `pairing code ${code.id}: the other instance's id did not match its key`);
            refuse("spoiled");
            void syncListener();
            return;
        }
        if (d.store.byKey(key) || d.store.byInstance(f.instanceId)) {
            d.store.endCode(code.id, "spoiled", now());
            audit("peer.refused", `pairing code ${code.id}: already paired with that instance`);
            refuse("already_paired");
            void syncListener();
            return;
        }
        const p = { id: `peer_${randomUUID().replace(/-/g, "").slice(0, 20)}`, instanceId: f.instanceId, name: cleanPeerName(f.name), key, address: "", state: "pending_confirm",
            confirmedByMe: false, confirmedByPeer: false, createdAt: now().toISOString() };
        d.store.addPeer(p);
        d.store.endCode(code.id, "accepted", now(), p.id);
        audit("peer.paired", `pairing ${p.id} created from code ${code.id}${code.label ? ` (${code.label})` : ""}; waiting for both owners to confirm`);
        send(c, { t: "bound", peerId: p.id });
        establish(c, p);
    }
    const pendingRaw = new Map(); // accepted TCP connections whose TLS handshake hasn't finished
    async function openListener() {
        if (server || !d.listen || stopped)
            return;
        if (!allowedExternalHost(d.listen.host))
            throw new Error(`peer listener: refusing to bind ${d.listen.host}`);
        const s = tls.createServer({
            key: d.identity.keyPem, cert: d.identity.certPem, requestCert: true, rejectUnauthorized: false, ...TLS_COMMON,
            secureOptions: cryptoConstants.SSL_OP_NO_TICKET, sessionTimeout: 0,
            handshakeTimeout: PEER_LIMITS.handshakeMs,
        }, (socket) => {
            // The raw socket's handshake timeout ends once TLS is up: firstFrame bounds hello or bind after it, and an established
            // session must stay up while idle (before, every session this listener accepted died after handshakeMs without traffic).
            const k = `${socket.remoteAddress}|${socket.remotePort}`;
            pendingRaw.get(k)?.setTimeout(0);
            pendingRaw.delete(k);
            onIncoming(socket);
        });
        s.on("tlsClientError", () => undefined);
        // A connection that never finishes TLS (silent, or stuck mid-handshake) is dropped after handshakeMs.
        s.on("connection", (raw) => {
            const k = `${raw.remoteAddress}|${raw.remotePort}`;
            pendingRaw.set(k, raw);
            raw.setTimeout(PEER_LIMITS.handshakeMs, () => raw.destroy());
            raw.once("close", () => { if (pendingRaw.get(k) === raw)
                pendingRaw.delete(k); });
        });
        s.maxConnections = PEER_LIMITS.maxConnections;
        await new Promise((ok, bad) => { s.once("error", bad); s.listen(d.listen.port, d.listen.host, ok); });
        const a = s.address();
        server = s;
        bound = { host: d.listen.host, port: typeof a === "object" && a ? a.port : d.listen.port };
    }
    async function closeListener() {
        const s = server;
        if (!s)
            return;
        server = undefined;
        bound = undefined;
        await new Promise((ok) => s.close(() => ok()));
    }
    /** Open only while a code is pending or a pairing exists (D44). */
    const syncListener = () => (sync = sync.then(async () => {
        const want = !!d.listen && !stopped && (d.store.liveCodes(now()) > 0 || d.store.peers().some((p) => p.state !== "cut"));
        if (want && !server) {
            try {
                await openListener();
            }
            catch (e) {
                console.error("peer listener:", e instanceof Error ? e.message : "failed");
            }
        }
        else if (!want && server)
            await closeListener();
    }).catch(() => undefined));
    // ---- the dialing side ----
    function dial(address, expectKey) {
        const at = parsePeerAddress(address);
        if (!at)
            return Promise.resolve(undefined);
        const { host, port } = at;
        return new Promise((resolve) => {
            let done = false;
            const finish = (v) => { if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(v);
            } };
            const socket = tls.connect({ host, port, key: d.identity.keyPem, cert: d.identity.certPem, rejectUnauthorized: false, checkServerIdentity: () => undefined, ...TLS_COMMON }, () => {
                const k = keyOf(socket);
                // The key, not the name: anything but the pinned key ends the connection before a frame is sent.
                if (!k || !timingSafeEqual(k, Buffer.from(expectKey))) {
                    audit("peer.refused", `the instance at ${address} presented a key other than the pinned one`);
                    socket.destroy();
                    finish(undefined);
                    return;
                }
                finish(attach(socket, () => undefined));
            });
            // The handshake must finish in time; an established session is never timed out for being quiet.
            const timer = setTimeout(() => { socket.destroy(); finish(undefined); }, PEER_LIMITS.handshakeMs);
            socket.once("error", () => finish(undefined));
            socket.once("close", () => finish(undefined));
        });
    }
    async function reconnect(p) {
        const c = await dial(p.address, p.key);
        if (!c)
            return;
        const cur = d.store.peer(p.id);
        if (!cur || cur.state === "cut") {
            c.socket.destroy();
            return;
        }
        const first = firstFrame(c, 1500);
        send(c, { t: "hello", instanceId: d.identity.instanceId });
        const f = await first; // either nothing yet (accepted; frames follow) or a refusal
        if (f?.t === "refused") {
            if (f.reason === "cut") {
                d.store.update(cur.id, { state: "cut" });
                audit("peer.cut", `the other instance had cut pairing ${cur.id}`);
                void syncListener();
            }
            c.socket.destroy();
            return;
        }
        if (c.socket.destroyed)
            return;
        establish(c, cur);
        if (f)
            onSessionFrame(c, f);
    }
    const timers = [];
    if (d.timers !== false) {
        const t1 = setInterval(() => { void link.reconnectNow(); for (const c of sessions.values())
            send(c, { t: "ping" }); void syncListener(); }, 30_000);
        t1.unref();
        timers.push(t1);
    }
    void syncListener();
    async function acceptOnce(raw) {
        const b = decodePairingCode(raw); // also refuses an address outside the rules (public, link-local, 0.0.0.0, bad port)
        if (!b)
            return fail(400, "bad_code", "that is not a pairing code, or its address is not a private-network address");
        const at = parsePeerAddress(b.a);
        // Loopback is a target too: only while our own listener is on loopback (dev and tests), never otherwise.
        if (isLoopbackHost(at.host) && !(d.listen && isLoopbackHost(d.listen.host)))
            return fail(400, "bad_code", "that code points at this machine's loopback address");
        if (Date.parse(b.e) <= now().getTime())
            return fail(410, "code_expired", "the code has expired; ask for a new one");
        if (b.i === d.identity.instanceId)
            return fail(400, "bad_code", "that code is from this instance");
        const key = fromBase64Url(b.k), secret = fromBase64Url(b.s);
        if (instanceIdOf(key) !== b.i)
            return fail(400, "bad_code", "the code's instance id does not match its key");
        if (d.store.byKey(key) || d.store.byInstance(b.i))
            return fail(409, "already_paired", "this instance is already paired with that one");
        const c = await dial(b.a, key);
        if (!c)
            return fail(502, "peer_unreachable", "could not reach that instance with the key in the code");
        const proof = createHmac("sha256", Buffer.from(secret)).update(c.socket.exportKeyingMaterial(32, PEER_EXPORTER_LABEL, Buffer.alloc(0))).digest();
        const reply = firstFrame(c);
        send(c, { t: "bind", code: b.c, proof: toBase64Url(proof), instanceId: d.identity.instanceId, name: d.name });
        const f = await reply;
        if (!f || f.t !== "bound") {
            c.socket.destroy();
            const why = f?.t === "refused" ? f.reason : "unknown";
            audit("peer.refused", f ? `the instance at ${b.a} refused the pairing code (${why})`
                : `the instance at ${b.a} stopped answering after the key check (closed or timed out; are both clocks within 5 minutes?)`);
            if (why === "spoiled")
                return fail(410, "code_spoiled", "a failed pairing attempt used this code up; ask for a new one");
            if (why === "expired")
                return fail(410, "code_expired", "the code has expired; ask for a new one");
            if (why === "already_paired")
                return fail(409, "already_paired", "that instance is already paired with this one");
            // Reached, and its pinned key checked, but no answer: it closed, or said nothing within PEER_LIMITS.handshakeMs. The
            // usual cause is a clock more than PEER_LIMITS.clockSkewMs off, which ends the connection at the first frame (QA on #48).
            if (!f)
                return fail(502, "peer_closed", "the other instance stopped answering; check that both clocks are within 5 minutes");
            return fail(403, "peer_refused", "the other instance refused the code (used or cancelled)");
        }
        const p = { id: `peer_${randomUUID().replace(/-/g, "").slice(0, 20)}`, instanceId: b.i, name: cleanPeerName(b.n), key: Buffer.from(key), address: b.a, state: "pending_confirm",
            confirmedByMe: false, confirmedByPeer: false, createdAt: now().toISOString() };
        d.store.addPeer(p);
        audit("peer.paired", `pairing ${p.id} accepted; waiting for both owners to confirm`);
        establish(c, p);
        await syncListener();
        return { ok: true, value: d.store.peer(p.id) };
    }
    const link = {
        listener: () => (bound ? { ...bound } : null),
        async createCode(label) {
            if (!d.listen)
                return fail(409, "no_listener", "the peer listener is turned off on this instance");
            if (d.store.codes(now()).length >= PEER_LIMITS.pendingCodesMax)
                return fail(429, "too_many", "too many codes are waiting; cancel one first");
            if (d.store.peers().filter((p) => p.state !== "cut").length >= PEER_LIMITS.peersMax)
                return fail(429, "too_many", "too many pairings");
            const id = `code_${randomUUID().replace(/-/g, "").slice(0, 16)}`, secret = randomBytes(32);
            const expiresAt = new Date(now().getTime() + PEER_LIMITS.codeTtlMs).toISOString();
            d.store.addCode({ id, label, secret, expiresAt });
            await syncListener();
            if (!bound) {
                d.store.cancelCode(id, now());
                return fail(503, "no_listener", "the peer listener could not open");
            }
            const host = bound.host.includes(":") ? `[${bound.host}]` : bound.host;
            const code = encodePairingCode({ v: 1, c: id, i: d.identity.instanceId, n: d.name, k: toBase64Url(d.identity.publicKey), a: `${host}:${bound.port}`, s: toBase64Url(secret), e: expiresAt });
            audit("peer.code_created", `pairing code ${id}${label ? ` (${label})` : ""}`);
            return { ok: true, value: { id, code, expiresAt } };
        },
        async cancelCode(id) {
            const ok = d.store.cancelCode(id, now());
            if (ok) {
                audit("peer.code_cancelled", `pairing code ${id}`);
                await syncListener();
            }
            return ok;
        },
        async accept(raw) {
            const t = Date.now();
            while (acceptTimes.length && acceptTimes[0] <= t - 60_000)
                acceptTimes.shift();
            if (acceptTimes.length >= PEER_LIMITS.acceptsPerMinute) {
                audit("peer.accept_refused", "too many pairing attempts this minute");
                return fail(429, "too_many", "too many pairing attempts; wait a minute");
            }
            acceptTimes.push(t);
            const r = await acceptOnce(raw);
            audit("peer.accept", r.ok ? `paired as ${r.value.id}` : `refused: ${r.code}`);
            return r;
        },
        codeState: (id) => d.store.codeState(id, now()),
        async confirm(id, fp) {
            const p = d.store.peer(id);
            if (!p)
                return fail(404, "not_found", "no such pairing");
            if (p.state === "cut")
                return fail(409, "not_found", "that pairing was cut");
            if (fp !== await fingerprint(p))
                return fail(409, "fingerprint_mismatch", "that is not the fingerprint this instance computed");
            if (!p.confirmedByMe) {
                d.store.update(id, { confirmedByMe: true });
                audit("peer.confirmed", `the owner confirmed the fingerprint of pairing ${id}`);
                const c = sessions.get(id);
                if (c)
                    send(c, { t: "confirm", fingerprint: fp });
                activate(id);
            }
            return { ok: true, value: d.store.peer(id) };
        },
        async reject(id) {
            const p = d.store.peer(id);
            if (!p)
                return fail(404, "not_found", "no such pairing");
            await link.cut(id);
            audit("peer.rejected", `the owner said the fingerprints of pairing ${id} differ`);
            return { ok: true, value: d.store.peer(id) };
        },
        async cut(id) {
            const p = d.store.peer(id);
            if (!p)
                return false;
            if (p.state !== "cut") {
                d.store.update(id, { state: "cut" });
                const c = sessions.get(id);
                if (c) {
                    send(c, { t: "cut" });
                    c.socket.end();
                    setTimeout(() => c.socket.destroy(), 500).unref();
                    sessions.delete(id);
                }
                audit("peer.cut", `the owner cut pairing ${id}`);
                await syncListener();
            }
            return true;
        },
        async view(p) {
            return { id: p.id, instanceId: p.instanceId, name: p.name, fingerprint: await fingerprint(p), state: p.state, confirmedByMe: p.confirmedByMe,
                confirmedByPeer: p.confirmedByPeer, connected: sessions.has(p.id) && p.state !== "cut", ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}),
                via: "direct", address: p.address, createdAt: p.createdAt };
        },
        connected: (id) => sessions.has(id),
        async reconnectNow() {
            await Promise.all(d.store.peers().filter((p) => p.state !== "cut" && p.address && !sessions.has(p.id)).map((p) => reconnect(p)));
        },
        async stop() {
            stopped = true;
            for (const t of timers)
                clearInterval(t);
            for (const c of sessions.values())
                c.socket.destroy();
            sessions.clear();
            await sync;
            await closeListener();
        },
    };
    return link;
}
