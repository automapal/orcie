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
];
