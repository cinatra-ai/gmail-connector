import { describe, it, expect } from "vitest";

import { registerGmailPrimitives } from "../mcp/registry";

// cinatra#5102: a registration declares how the chat shows a call of the tool
// as a step. `gmail_email_send` declares the label the chat shows when a call
// completes, and no other tool of this connector declares a chat step.
describe("gmail_email_send declares its chat step (cinatra#5102)", () => {
  function registeredConfigs(): Map<string, Record<string, unknown>> {
    const configs = new Map<string, Record<string, unknown>>();
    const server = {
      registerTool: (name: string, config: Record<string, unknown>) => {
        configs.set(name, config);
      },
    } as unknown as Parameters<typeof registerGmailPrimitives>[0];
    registerGmailPrimitives(server);
    return configs;
  }

  it("registers gmail_email_send with chatStep { label: \"Email sent\" }", () => {
    const config = registeredConfigs().get("gmail_email_send");
    expect(config).toBeDefined();
    expect(config!.chatStep).toEqual({ label: "Email sent" });
  });

  it("declares a chat step on gmail_email_send only", () => {
    const declared = [...registeredConfigs()]
      .filter(([, config]) => "chatStep" in config)
      .map(([name]) => name);
    expect(declared).toEqual(["gmail_email_send"]);
  });
});
