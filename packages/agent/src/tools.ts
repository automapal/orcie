/** The tools the platform offers an agent (D29). Each call is executed by the server, in the context of the running turn. */
export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

const str = (description: string, max = 2000) => ({ type: "string", description, maxLength: max });

export const TOOLS: readonly ToolDef[] = [
  { name: "remember", description: "Save a durable note to your long-term memory (shown to you in later conversations).",
    inputSchema: { type: "object", properties: { text: str("The fact to remember, one or two sentences.") }, required: ["text"], additionalProperties: false } },
  { name: "recall", description: "Search your notes and your own conversations for a topic.",
    inputSchema: { type: "object", properties: { query: str("Words to look for.", 200), limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"], additionalProperties: false } },
  { name: "read_room", description: "Read the most recent messages of a conversation you are part of.",
    inputSchema: { type: "object", properties: { conversationId: str("Conversation id.", 64), limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["conversationId"], additionalProperties: false } },
  { name: "send_message", description: "Post a message into your own direct message with the owner or into a room you are part of. Fire and forget: it does not wait for an answer.",
    inputSchema: { type: "object", properties: { conversationId: str("Conversation id.", 64), text: str("The message.", 8000) }, required: ["conversationId", "text"], additionalProperties: false } },
  { name: "remind_me", description: "Set a reminder for yourself. When it is due you are woken in your direct message with the owner, with your note. Give exactly one of in or at.",
    inputSchema: { type: "object", properties: {
      in: str("How long from now: a number and m, h or d, like 20m, 2h or 1d (1 minute to 14 days).", 8),
      at: str("When, as a UTC time like 2026-12-05T09:00Z (1 minute to 14 days ahead).", 30),
      note: str("What to do then, in your own words.", 500),
    }, required: ["note"], additionalProperties: false } },
  { name: "list_reminders", description: "List your pending reminders.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "cancel_reminder", description: "Cancel one of your pending reminders.",
    inputSchema: { type: "object", properties: { id: str("Reminder id, from remind_me or list_reminders.", 40) }, required: ["id"], additionalProperties: false } },
  { name: "promise_add", description: "Record a commitment you made, optionally with a due date. Open promises are shown to you on every turn until you mark them done.",
    inputSchema: { type: "object", properties: { text: str("What you promised, and to whom.", 500), due: str("Due time in UTC, like 2026-12-05T09:00Z.", 30) }, required: ["text"], additionalProperties: false } },
  { name: "promise_list", description: "List your open promises, or all of them.",
    inputSchema: { type: "object", properties: { all: { type: "boolean", description: "Include done and cancelled ones." } }, additionalProperties: false } },
  { name: "promise_done", description: "Mark one of your open promises as kept.",
    inputSchema: { type: "object", properties: { id: str("Promise id.", 40) }, required: ["id"], additionalProperties: false } },
  { name: "promise_cancel", description: "Cancel one of your open promises that no longer applies.",
    inputSchema: { type: "object", properties: { id: str("Promise id.", 40) }, required: ["id"], additionalProperties: false } },
  { name: "request_browser_help", description: "Only if you have your own browser. Ask the owner to take over your browser, for a sign-in, a CAPTCHA or a payment you must not do yourself, and wait for them to hand it back. Once you have browsed in this turn, the owner sees only that you need help and on which site, not your reason. At most 6 requests a day. Returns the owner's note; if they haven't finished, call it again to keep waiting.",
    inputSchema: { type: "object", properties: { reason: str("What you need the owner to do, in one or two sentences.", 500) }, required: ["reason"], additionalProperties: false } },
  { name: "hire_agent", description: "HR only. Hire a new agent when the owner asked for it in your direct message. The platform refuses it otherwise.",
    inputSchema: { type: "object", properties: {
      name: str("The new agent's name: 1 to 40 letters, digits, spaces, _ or -.", 40),
      providerId: str("AI provider id; defaults to your own.", 40),
      model: str("Model name; defaults to your own.", 80),
      resources: { type: "object", properties: { cpus: { type: "number", minimum: 0.25 }, memoryMb: { type: "integer", minimum: 256 } }, required: ["cpus", "memoryMb"], additionalProperties: false },
      profile: { type: "object", description: "What the new agent is for, from the owner's request. It becomes the agent's standing brief.", properties: {
        role: str("Job title, up to 60 characters.", 60),
        description: str("One or two sentences on what the agent does, up to 200 characters.", 200),
        instructions: str("How it should work, up to 4000 characters.", 4000),
      }, additionalProperties: false },
    }, required: ["name"], additionalProperties: false } },
  { name: "create_room", description: "HR only. Create a room with existing agents when the owner asked for it in your direct message.",
    inputSchema: { type: "object", properties: {
      title: str("Room title, up to 60 characters.", 60),
      agentIds: { type: "array", items: str("Agent id.", 64), maxItems: 50 },
    }, required: ["title", "agentIds"], additionalProperties: false } },
  { name: "vault_list", description: "List the logins the owner has granted you (service, account and login address; never a password).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "vault_get", description: "Get the account and password for one granted service, right before you use it. Type it straight into the login form; never write it into a message, file, note or log. For the rest of this turn you can only reach that login's own website, and shell commands, file writes and remember are refused.",
    inputSchema: { type: "object", properties: { service: str("The service name as listed by vault_list, or the login email.", 254) }, required: ["service"], additionalProperties: false } },
];
