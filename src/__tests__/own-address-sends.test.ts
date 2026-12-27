import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";
import { sendGmailMessage } from "../index";

vi.mock("server-only", () => ({}));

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
  { sendAsEmail: "odd@example.com" },
];

// The documented paths of the Gmail API; any other request is refused.
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

let sentFrom: string[];
let connection: { connectionId: string; email?: string } | null;
let sendAs: unknown;
/** Whose mailbox was asked for its sender addresses, once per request. */
let askedFor: Array<string | undefined>;
const stored = { read: vi.fn(), write: vi.fn() };

function useMailbox(savedEmail: string | undefined, { aliasesFail = false } = {}): void {
  connection = { connectionId: "c-1", email: savedEmail };
  const deps = {
    readConnectorConfigFromDatabase: (id: string, fallback: unknown) => {
      stored.read(id);
      return fallback;
    },
    writeConnectorConfigToDatabase: stored.write,
    nango: {
      getPrimarySavedConnection: () => connection,
      clearConnectionRecords: vi.fn(),
    },
    oauth: {
      getStatus: vi.fn(),
      refreshAccessTokenIfNeeded: async () => ({ accessToken: "t", accountEmail: LOGIN }),
      apiFetch: async ({ url, body }: { url: string; body?: { raw: string } }, options?: { userId?: string }) => {
        if (url === `${GMAIL}/settings/sendAs`) {
          askedFor.push(options?.userId);
          if (aliasesFail) throw new Error("the alias lookup fails");
          return { sendAs };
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
  askedFor = [];
  sendAs = SEND_AS;
  vi.clearAllMocks();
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

describe("the addresses a mailbox can send from", () => {
  const list = async () => (await gmailEmailConnector.listFromAddresses!({ userId: "u-1" })).map(({ email }) => email);

  it("are the primary one and the verified ones, and just those send", async () => {
    useMailbox(undefined);
    const listed = await list();
    expect(listed).toEqual([MAILBOX, "sales@example.com"]);
    for (const { sendAsEmail } of SEND_AS) {
      const sends = await send(sendAsEmail).then(() => true, () => false);
      expect([sendAsEmail, sends]).toEqual([sendAsEmail, listed.includes(sendAsEmail)]);
    }
  });

  it("are read from the mailbox of the acting person at each question, and the stored list plays no part", async () => {
    useMailbox(MAILBOX);
    await list();
    sendAs = [{ sendAsEmail: "other@example.com", isPrimary: true }];
    expect(await list()).toEqual(["other@example.com"]);
    expect(askedFor).toEqual(["u-1", "u-1"]);
    expect(stored.read).not.toHaveBeenCalled();
    expect(stored.write).not.toHaveBeenCalled();
  });

  it("are none without a connected mailbox, and Gmail is not asked", async () => {
    useMailbox(MAILBOX);
    connection = null;
    expect(await list()).toEqual([]);
    expect(askedFor).toEqual([]);
  });

  it("are not known when Gmail does not answer with a list", async () => {
    useMailbox(MAILBOX, { aliasesFail: true });
    await expect(list()).rejects.toThrow("the alias lookup fails");
    useMailbox(MAILBOX);
    for (const answer of [undefined, null, {}, "x"]) {
      sendAs = answer;
      await expect(list()).rejects.toThrow("did not return the sender addresses");
    }
  });
});
