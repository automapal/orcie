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
      web: { type: "boolean", description: "Whether the new agent may search and read the web. Defaults to true." },
    }, required: ["name"], additionalProperties: false } },
  { name: "create_room", description: "HR only. Create a room with existing agents when the owner asked for it in your direct message.",
    inputSchema: { type: "object", properties: {
      title: str("Room title, up to 60 characters.", 60),
      agentIds: { type: "array", items: str("Agent id.", 64), maxItems: 50 },
    }, required: ["title", "agentIds"], additionalProperties: false } },
];
