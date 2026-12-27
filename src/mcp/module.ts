import { registerGmailPrimitives } from "./registry";
import type { ExtensionMcpToolServer } from "@cinatra-ai/sdk-extensions";

export function createGmailModule() {
  return {
    registerCapabilities: (server: ExtensionMcpToolServer) => registerGmailPrimitives(server),
  };
}
