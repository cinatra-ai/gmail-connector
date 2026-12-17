import { describe, it, expect } from "vitest";

import { registerGmailPrimitives } from "../mcp/registry";

// cinatra#4515: a registration states whether its tool acts outward on a
// person's behalf. `outward: {}` states that it does, `outward: "none"` that it
// does not (it only reads, or changes only this instance's own records), and no
// field states nothing. This test pins what every tool of this connector
// registers, so a new tool, or a changed statement, shows up here.
describe("what each Gmail tool states about acting outward (cinatra#4515)", () => {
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

  const UNSTATED = "(nothing stated)";
  function statement(config: Record<string, unknown>): unknown {
    return "outward" in config ? config.outward : UNSTATED;
  }

  it("states exactly: none on the four read tools, {} on send", () => {
    const stated = Object.fromEntries(
      [...registeredConfigs()].map(([name, config]) => [name, statement(config)]),
    );
    expect(stated).toEqual({
      gmail_status: "none",
      gmail_aliases_list: "none",
      gmail_aliases_refresh: "none",
      gmail_email_send: {},
      gmail_email_find_reply: "none",
    });
  });

  it("states the exact text \"none\" on the read tools, not another value", () => {
    const configs = registeredConfigs();
    for (const name of [
      "gmail_status",
      "gmail_aliases_list",
      "gmail_aliases_refresh",
      "gmail_email_find_reply",
    ]) {
      expect(configs.get(name)?.outward).toBe("none");
    }
  });
});
