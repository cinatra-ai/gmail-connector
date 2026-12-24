/**
 * Finding an answer without a conversation id (cinatra#6836).
 *
 * A mailbox can send from several addresses. An answer goes to the address the
 * mail was sent from, which need not be the account's main address, so the
 * search must not ask for mail to the main address only. The made-up mailbox
 * below applies the search terms the connector sends, as Gmail does.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { registerGmailConnector, _resetGmailDepsForTests, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";

type Mail = { id: string; from: string; to: string; at: string; trashed?: boolean };

const SENT_AFTER = "2026-01-10T09:00:00.000Z";
const ANSWER: Mail = {
  id: "m-1",
  from: "Ada <ada@example.org>",
  to: "sales@example.com",
  at: "2026-01-12T08:30:00.000Z",
};

function mailboxWith(mails: Mail[]): GmailConnectorDeps {
  const apiFetch = vi.fn(async ({ url }: { url: string }) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/messages")) {
      const terms = (searchParams.get("q") ?? "").split(" ").map((term) => {
        const at = term.indexOf(":");
        return [term.slice(0, at), term.slice(at + 1)] as const;
      });
      const found = mails.filter(
        (mail) =>
          (!mail.trashed || searchParams.get("includeSpamTrash") === "true") &&
          terms.every(([key, value]) => {
            if (key === "from") return mail.from.includes(value);
            if (key === "to") return mail.to.includes(value);
            if (key === "after") return new Date(mail.at).getTime() >= Number(value) * 1000;
            throw new Error(`unexpected search term ${key}`);
          }),
      );
      return found.length ? { messages: found.map(({ id }) => ({ id, threadId: "t-1" })) } : {};
    }
    const mail = mails.find(({ id }) => pathname.endsWith(`/messages/${id}`));
    if (!mail) throw new Error("Requested entity was not found.");
    return {
      id: mail.id,
      threadId: "t-1",
      internalDate: String(new Date(mail.at).getTime()),
      payload: { headers: [{ name: "From", value: mail.from }] },
    };
  });
  return {
    readConnectorConfigFromDatabase: vi.fn((_id: string, fallback: unknown) => fallback) as never,
    writeConnectorConfigToDatabase: vi.fn(),
    nango: {
      getPrimarySavedConnection: vi.fn(() => null),
      clearConnectionRecords: vi.fn(async () => undefined),
    },
    oauth: {
      getStatus: vi.fn(async () => ({ status: "not_connected" as const })),
      apiFetch: apiFetch as never,
      refreshAccessTokenIfNeeded: vi.fn(async () => ({ accessToken: "t", accountEmail: "me@example.com" })),
    },
    requireSessionUserId: vi.fn(async () => "u1"),
  };
}

const lookFor = (recipientEmail: string) =>
  gmailEmailConnector.findReply({ recipientEmail, sentAfter: SENT_AFTER, userId: "u1" });

beforeEach(() => {
  _resetGmailDepsForTests();
});

describe("findReply without a conversation id", () => {
  it("finds an answer sent to another sending address of the mailbox", async () => {
    registerGmailConnector(mailboxWith([ANSWER]));
    expect(await lookFor("ada@example.org")).toMatchObject({
      fromEmail: "ada@example.org",
      receivedAt: ANSWER.at,
    });
  });

  it("still finds an answer sent to the main address", async () => {
    registerGmailConnector(mailboxWith([{ ...ANSWER, to: "me@example.com" }]));
    expect(await lookFor("ada@example.org")).toMatchObject({ receivedAt: ANSWER.at });
  });

  it("finds an answer the person has already moved to the bin", async () => {
    registerGmailConnector(mailboxWith([{ ...ANSWER, trashed: true }]));
    expect(await lookFor("ada@example.org")).toMatchObject({ receivedAt: ANSWER.at });
  });

  it("finds none in a mail from before the given time or from somebody else", async () => {
    registerGmailConnector(mailboxWith([{ ...ANSWER, at: "2026-01-09T08:00:00.000Z" }]));
    expect(await lookFor("ada@example.org")).toBeNull();
    expect(await lookFor("bob@example.org")).toBeNull();
  });
});
