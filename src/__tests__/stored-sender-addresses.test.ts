import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";
import {
  getStoredGmailSendAsAddresses,
  gmailChatUserContextProvider,
  gmailSenderIdentitiesProvider,
  refreshGmailSendAsAddresses,
  refreshUserGmailSendAsAddresses,
  sendGmailMessage,
} from "../index";
import { createGmailPrimitiveHandlers } from "../mcp/handlers";

// The stored list of sender addresses is read in five places: the setup page,
// the chat, the agent screens, the email connector and the alias tool. It holds
// what the connected mailbox can send from now, and nothing else.

const USER = "u-1";
const SEND_AS = [
  { sendAsEmail: "mailbox@example.com", isPrimary: true, displayName: "Ada" },
  { sendAsEmail: "sales@example.com", verificationStatus: "accepted" },
  { sendAsEmail: "new@example.com", verificationStatus: "pending" },
  { sendAsEmail: "odd@example.com" },
];
const USABLE = ["mailbox@example.com", "sales@example.com"];

let connection: { connectionId: string; email?: string } | null;
let sendAs: unknown[] | Error;
let askedFor: Array<string | undefined>;

beforeEach(() => {
  const store = new Map<string, unknown>();
  connection = { connectionId: "c-1", email: "mailbox@example.com" };
  sendAs = SEND_AS;
  askedFor = [];
  registerGmailConnector({
    readConnectorConfigFromDatabase: (id: string, fallback: unknown) => store.get(id) ?? fallback,
    writeConnectorConfigToDatabase: (id: string, value: unknown) => void store.set(id, value),
    nango: {
      getPrimarySavedConnection: (key: string) => (key === "gmail" ? connection : null),
      clearConnectionRecords: vi.fn(),
    },
    oauth: {
      getStatus: async () => ({ status: "connected" }),
      refreshAccessTokenIfNeeded: vi.fn(),
      apiFetch: async ({ url }: { url: string }, options?: { userId?: string }) => {
        if (url.endsWith("/users/me/settings/sendAs")) {
          askedFor.push(options?.userId);
          if (sendAs instanceof Error) throw sendAs;
          return { sendAs };
        }
        if (url.endsWith("/users/me/messages/send")) return { id: "m-1", threadId: "t-1" };
        if (url.includes("/users/me/messages/m-1?format=metadata")) return {};
        throw new Error(`Not a path of the Gmail API: ${url}`);
      },
    },
    requireSessionUserId: vi.fn(),
  } as unknown as GmailConnectorDeps);
});
afterEach(() => _resetGmailDepsForTests());

const aliasTool = (name: "gmail_aliases_list" | "gmail_aliases_refresh", userId?: string) =>
  createGmailPrimitiveHandlers()[name]({
    primitiveName: name,
    input: {},
    actor: { actorType: "human", source: "a2a", userId },
    mode: "agentic",
  } as never);

/** What each reader of the stored list shows for the person. */
async function readers(): Promise<Record<string, string[]>> {
  const page = getStoredGmailSendAsAddresses(USER);
  const chat = gmailChatUserContextProvider.impl.buildSections({ userId: USER }).join();
  return {
    page: page.aliases.map(({ email }) => email),
    addresses: page.addresses,
    chat: chat.match(/[a-z]+@example\.com/g) ?? [],
    screens: gmailSenderIdentitiesProvider.impl.getSenderIdentities({ userId: USER }).map(({ email }) => email),
    email: (await gmailEmailConnector.listFromAddresses!({ userId: USER })).map(({ email }) => email),
    tool: ((await aliasTool("gmail_aliases_list", USER)) as typeof page).addresses,
  };
}

const everyReader = (emails: string[]) => ({
  page: emails,
  addresses: emails,
  chat: emails,
  screens: emails,
  email: emails,
  tool: emails,
});

describe("the stored sender addresses", () => {
  it("a refresh stores what Gmail sends from, and every reader shows just that", async () => {
    expect((await refreshUserGmailSendAsAddresses(USER)).map(({ email }) => email)).toEqual(USABLE);
    expect(await readers()).toEqual(everyReader(USABLE));
  });

  it("a refresh of the shared connection leaves out the same addresses", async () => {
    expect((await refreshGmailSendAsAddresses()).map(({ email }) => email)).toEqual(USABLE);
    expect(getStoredGmailSendAsAddresses().addresses).toEqual(USABLE);
  });

  it("each address is shown exactly when a mail can be sent from it", async () => {
    await refreshUserGmailSendAsAddresses(USER);
    const shown = getStoredGmailSendAsAddresses(USER).addresses;
    for (const { sendAsEmail } of SEND_AS) {
      const sent = await sendGmailMessage(
        { to: ["ada@example.org"], subject: "Hello", textBody: "Body", fromEmail: sendAsEmail },
        { userId: USER },
      ).then(
        () => true,
        () => false,
      );
      expect([sendAsEmail, sent]).toEqual([sendAsEmail, shown.includes(sendAsEmail)]);
    }
  });

  it("without a connection no reader shows an address or a time", async () => {
    await refreshUserGmailSendAsAddresses(USER);
    connection = null;
    expect(await readers()).toEqual(everyReader([]));
    expect(getStoredGmailSendAsAddresses(USER).syncedAt).toBeUndefined();
  });

  for (const [change, next] of [
    ["another account under the same connection", { connectionId: "c-1", email: "other@example.com" }],
    ["another connection without a saved address", { connectionId: "c-2" }],
  ] as const) {
    it(`${change} does not take over the old list when its refresh fails`, async () => {
      await refreshUserGmailSendAsAddresses(USER);
      connection = next;
      sendAs = new Error("the alias lookup fails");
      await expect(refreshUserGmailSendAsAddresses(USER)).rejects.toThrow("the alias lookup fails");
      expect(await readers()).toEqual(everyReader([]));

      sendAs = [{ sendAsEmail: "other@example.com", isPrimary: true }];
      await refreshUserGmailSendAsAddresses(USER);
      expect(await readers()).toEqual(everyReader(["other@example.com"]));
    });
  }

  it("the alias tools act on the mailbox of the acting person, as sending does", async () => {
    await aliasTool("gmail_aliases_refresh", USER);
    expect(askedFor).toEqual([USER]);
    expect(await readers()).toEqual(everyReader(USABLE));
    expect(getStoredGmailSendAsAddresses().addresses).toEqual([]);

    await aliasTool("gmail_aliases_refresh");
    expect(askedFor).toEqual([USER, undefined]);
  });
});
