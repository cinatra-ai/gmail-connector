import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { sendGmailMessage } from "../index";

// cinatra#7121: the mailbox's own address sends. The connection service tags a
// connection with the person's Cinatra login, and the token answer hands that
// login back as the account; the address of the mailbox itself is the one saved
// with the connection. Gmail states a verification status for custom aliases
// only, never for the primary address.

const MAILBOX = "mailbox@example.com";
const LOGIN = "login@example.com";
const SEND_AS = [
  { sendAsEmail: MAILBOX, isPrimary: true },
  { sendAsEmail: "sales@example.com", verificationStatus: "accepted" },
  { sendAsEmail: "new@example.com", verificationStatus: "pending" },
];

// The documented paths of the Gmail API; any other request is refused.
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

let sentFrom: string[];

function useMailbox(savedEmail: string | undefined, { aliasesFail = false } = {}): void {
  const deps = {
    readConnectorConfigFromDatabase: (_id: string, fallback: unknown) => fallback,
    writeConnectorConfigToDatabase: vi.fn(),
    nango: {
      getPrimarySavedConnection: () => ({ connectionId: "c-1", email: savedEmail }),
      clearConnectionRecords: vi.fn(),
    },
    oauth: {
      getStatus: vi.fn(),
      refreshAccessTokenIfNeeded: async () => ({ accessToken: "t", accountEmail: LOGIN }),
      apiFetch: async ({ url, body }: { url: string; body?: { raw: string } }) => {
        if (url === `${GMAIL}/settings/sendAs`) {
          if (aliasesFail) throw new Error("the alias lookup fails");
          return { sendAs: SEND_AS };
        }
        if (url === `${GMAIL}/messages/send`) {
          const mail = Buffer.from(body!.raw, "base64url").toString("utf8");
          sentFrom.push(/^From: (.*)$/m.exec(mail)![1].trim());
          return { id: "m-1", threadId: "t-1" };
        }
        if (url.startsWith(`${GMAIL}/messages/m-1?format=metadata`)) return {};
        throw new Error(`Not a path of the Gmail API: ${url}`);
      },
    },
    requireSessionUserId: vi.fn(),
  } as unknown as GmailConnectorDeps;
  registerGmailConnector(deps);
}

const send = (fromEmail?: string) =>
  sendGmailMessage({ to: ["ada@example.com"], subject: "Hello", textBody: "Body", fromEmail }, { userId: "u-1" });

beforeEach(() => {
  sentFrom = [];
});
afterEach(() => _resetGmailDepsForTests());

describe("the sender of a Gmail message", () => {
  // A saved address needs no alias lookup, so that lookup fails there.
  for (const [saved, name, aliasesFail] of [
    [MAILBOX, "saved with the connection", true],
    [undefined, "not saved with the connection", false],
  ] as const) {
    it(`the mailbox's own address sends when it is ${name}`, async () => {
      useMailbox(saved, { aliasesFail });
      await send(MAILBOX.toUpperCase());
      expect(sentFrom).toEqual([MAILBOX]);
    });

    it(`without a named sender the mailbox's own address sends when it is ${name}`, async () => {
      useMailbox(saved, { aliasesFail });
      await send();
      expect(sentFrom).toEqual([MAILBOX]);
    });
  }

  it("the person's Cinatra login is refused when the mailbox cannot send as it", async () => {
    useMailbox(MAILBOX);
    await expect(send(LOGIN)).rejects.toThrow(`cannot send as ${LOGIN}`);
    expect(sentFrom).toEqual([]);
  });

  it("a verified alias sends and an unverified one is refused", async () => {
    useMailbox(MAILBOX);
    await send("sales@example.com");
    await expect(send("new@example.com")).rejects.toThrow("is not verified yet");
    expect(sentFrom).toEqual(["sales@example.com"]);
  });
});
