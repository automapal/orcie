// #1794 slice 4 [automapal-orcie-be-3]: `chat-relay-two`, the second fake channel plugin of d1794-channel-files.md §10.3, shipped
// with the harness so any test can run the generic file protocol against a plugin shaped unlike `chat-bridge`: another host
// (`files.relay.example`), another file key format (`rl2:<id>`) and another upload shape (one `bodyFile` PUT per file, not
// `multipart`). Its vendor is made up and lives in memory (`relayTwoVendor`); no real vendor code lives in main.
import type { PluginFetchResult } from "@orcie/contract";
import type { HarnessOptions, HarnessReplyFile } from "../harness.js";
import { definePlugin, PluginError, type Plugin } from "../runtime.js";

export const RELAY_TWO = {
  pluginId: "chat-relay-two",
  host: "files.relay.example",
  channel: "rooms",
  hook: "relay",
  /** The token the fake vendor sends on each event, checked by core in a binding's `RELAY_TOKEN` slot. */
  slot: "RELAY_TOKEN",
  header: "x-relay-token",
} as const;

/** One event as the fake vendor posts it. */
export interface RelayTwoEvent {
  team: string;
  room: string;
  id: string;
  from: { id: string; name: string };
  text: string;
  /** Its files, by the vendor's own id; the plugin turns each into an `rl2:<id>` key. */
  files?: { id: string; name: string; bytes?: number; mime?: string }[];
}

export interface RelayTwoVendor {
  /** Put a file on the vendor and get its id, for an event's `files`. */
  serve(file: HarnessReplyFile): string;
  /** Texts the plugin posted into a room. */
  readonly messages: { room: string; text: string; key: string }[];
  /** Files the plugin uploaded into a room, with the bytes the host sent. */
  readonly received: { room: string; name: string; contentType?: string; body: string }[];
  /** Make the next `n` uploads answer 503. */
  failUploads(n?: number): void;
  /** The harness's `fetch` answer: this vendor's API. */
  readonly fetch: NonNullable<HarnessOptions["fetch"]>;
}

export function relayTwoVendor(): RelayTwoVendor {
  const files = new Map<string, HarnessReplyFile>();
  const messages: RelayTwoVendor["messages"] = [];
  const received: RelayTwoVendor["received"] = [];
  let next = 1;
  let failing = 0;
  const base = `https://${RELAY_TWO.host}/v2/`;
  return {
    serve(file) {
      const id = `f${next++}`;
      files.set(id, file);
      return id;
    },
    messages, received,
    failUploads(n = 1) { failing = n; },
    fetch(req, ctx): PluginFetchResult {
      if (!req.url.startsWith(base)) return { status: 404, headers: {}, body: "" };
      const path = req.url.slice(base.length).split("/").map(decodeURIComponent);
      if (req.method === "GET" && path[0] === "blobs" && path.length === 2) {
        const f = files.get(path[1] ?? "");
        return f === undefined ? { status: 404, headers: {}, body: "" } : { status: 200, headers: { "content-type": f.contentType }, body: f.body };
      }
      if (req.method === "POST" && path[0] === "rooms" && path[2] === "messages" && path.length === 3 && "body" in req && typeof req.body === "string") {
        const m = JSON.parse(req.body) as { text: string; key: string };
        messages.push({ room: path[1] ?? "", text: m.text, key: m.key });
        return { status: 201, headers: {}, body: "{}" };
      }
      if (req.method === "PUT" && path[0] === "rooms" && path[2] === "files" && path.length === 4 && ctx.upload?.file !== undefined) {
        if (failing > 0) { failing--; return { status: 503, headers: {}, body: "" }; }
        const contentType = req.headers?.["content-type"];
        received.push({ room: path[1] ?? "", name: path[3] ?? "", ...(contentType !== undefined ? { contentType } : {}), body: ctx.upload.file.body });
        return { status: 201, headers: {}, body: "" };
      }
      return { status: 400, headers: {}, body: "" };
    },
  };
}

/** The keys this plugin hands core: `rl2:` and the vendor's file id. */
const KEY = /^rl2:([A-Za-z0-9_-]{1,64})$/;

/** The `chat-relay-two` plugin: its hook checks the vendor's token through core and delivers each event with its files. */
export function chatRelayTwo(): Plugin {
  const api = (path: string) => `https://${RELAY_TWO.host}/v2/${path}`;
  return definePlugin({
    hooks: {
      async [RELAY_TWO.hook](req, orcie) {
        if (req.requestId === undefined) return { status: 400 };
        const check = await orcie.hook.verify({ requestId: req.requestId, scheme: { type: "token", header: RELAY_TWO.header }, slot: RELAY_TWO.slot });
        if (!check.ok) return { status: 401, body: check.code };
        const ev = JSON.parse(req.body) as RelayTwoEvent;
        try {
          const res = await orcie.channel.deliver({
            channel: RELAY_TWO.channel, tenant: ev.team, group: ev.room, event: ev.id, message: ev.id, sender: ev.from, text: ev.text,
            mention: true, requestId: req.requestId,
            ...(ev.files !== undefined && ev.files.length > 0
              ? { files: ev.files.map((f) => ({ key: `rl2:${f.id}`, name: f.name, ...(f.bytes !== undefined ? { size: f.bytes } : {}), ...(f.mime !== undefined ? { contentType: f.mime } : {}) })) }
              : {}),
          });
          return { status: 200, body: JSON.stringify(res) };
        } catch (e) {
          return { status: 422, body: e instanceof PluginError ? e.code : "error" };
        }
      },
    },
    channels: {
      [RELAY_TWO.channel]: {
        async onReply(msg, orcie) {
          const r = await orcie.fetch({ url: api(`rooms/${encodeURIComponent(msg.group)}/messages`), method: "POST", body: JSON.stringify({ text: msg.text, key: msg.key }) });
          if (r.status < 200 || r.status > 299) throw new PluginError("vendor_down");
        },
        async onReplyFile(file, msg, orcie) {
          await orcie.channel.uploadFile(file.fileRef, {
            url: api(`rooms/${encodeURIComponent(msg.group)}/files/${encodeURIComponent(file.name)}`), headers: { "content-type": file.contentType },
          });
        },
        async onFileGet(req, orcie) {
          const id = KEY.exec(req.key)?.[1];
          if (id === undefined) throw new PluginError("bad_key");
          await orcie.channel.saveFile(req.saveRef, { url: api(`blobs/${id}`) });
        },
      },
    },
  });
}

/** What an owner grants `chat-relay-two`: the hook, the channel entry with files both ways and the vendor's token slot. */
export const chatRelayTwoGrants = (maxBytes = 64 * 1024): NonNullable<HarnessOptions["grants"]> => ({
  ports: {
    hooks: [{ path: RELAY_TWO.hook }],
    channels: [{
      id: RELAY_TWO.channel, label: "Relay rooms", hook: RELAY_TWO.hook, files: { in: true, out: true, maxBytes },
      secrets: [{ name: RELAY_TWO.slot, label: "Relay token", hosts: [RELAY_TWO.host] }],
    }],
  },
  net: [RELAY_TWO.host],
});
