import type { ExtensionPrimitiveRequest } from "@cinatra-ai/sdk-extensions";
import {
  getGmailConnectorStatus,
  getStoredGmailSendAsAddresses,
  refreshGmailSendAsAddresses,
} from "../index";

export function createGmailPrimitiveHandlers() {
  return {
    "gmail_status": async (_request: ExtensionPrimitiveRequest<unknown>) => {
      return getGmailConnectorStatus();
    },

    "gmail_aliases_list": async (_request: ExtensionPrimitiveRequest<unknown>) => {
      return getStoredGmailSendAsAddresses();
    },

    "gmail_aliases_refresh": async (_request: ExtensionPrimitiveRequest<unknown>) => {
      return refreshGmailSendAsAddresses();
    },
  } as const;
}
