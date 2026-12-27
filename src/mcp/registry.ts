import { z } from "zod";
import type { ExtensionMcpToolServer, ExtensionMcpToolResult } from "@cinatra-ai/sdk-extensions";
import { createGmailPrimitiveHandlers } from "./handlers";

const TOOL_META: Record<string, { description: string; inputSchema: z.ZodTypeAny }> = {
  "gmail_status": {
    description: "Get the current Gmail connector connection status.",
    inputSchema: z.object({}),
  },
  "gmail_aliases_list": {
    description: "List all stored Gmail send-as aliases (configured sender addresses).",
    inputSchema: z.object({}),
  },
  "gmail_aliases_refresh": {
    description: "Refresh the list of Gmail send-as aliases from the Gmail API.",
    inputSchema: z.object({}),
  },
};

// cinatra#4515: every tool of this connector states that it does not act
// outward, `outward: "none"`. `gmail_aliases_refresh` reads the send-as
// addresses from Gmail and stores them in this instance; `gmail_status` reports
// the connection status and `gmail_aliases_list` returns the addresses this
// instance has stored. None of them sends, changes or deletes anything in the
// mailbox. The statement lets the
// host tell "does not act outward" from "nothing stated". It is a statement, not
// a permission: the host still decides the tool by its own rules. A host older
// than SDK ABI 2.9.0 cannot read the value and holds the tool during an agent
// run. Spread from a constant so an SDK config type without the value still
// accepts it.
const NO_OUTWARD_TOOL_NAMES = new Set([
  "gmail_status",
  "gmail_aliases_list",
  "gmail_aliases_refresh",
]);
const NO_OUTWARD = { outward: "none" as const };

export function registerGmailPrimitives(server: ExtensionMcpToolServer) {
  const handlers = createGmailPrimitiveHandlers();

  for (const [name, handler] of Object.entries(handlers)) {
    const meta = TOOL_META[name] ?? { description: name, inputSchema: z.object({}).passthrough() };
    server.registerTool(
      name,
      {
        title: name,
        description: meta.description,
        inputSchema: meta.inputSchema,
        ...(NO_OUTWARD_TOOL_NAMES.has(name) ? NO_OUTWARD : {}),
      },
      async (input): Promise<ExtensionMcpToolResult> => {
        const result = await handler({
          primitiveName: name,
          input,
          actor: { actorType: "model", source: "agent" },
          mode: "agentic",
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: Array.isArray(result) ? { items: result } : typeof result === "object" && result !== null ? (result as Record<string, unknown>) : { result },
        };
      },
    );
  }
}
