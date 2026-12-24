/**
 * Finding an answer without a conversation id (cinatra#6836), and the unchanged
 * lookup with one.
 *
 * A mailbox can send from several addresses. An answer goes to the address the
 * mail was sent from, which need not be the account's main address, so the
 * search without a conversation id must not ask for mail to the main address
 * only. The made-up mailbox below applies the search terms the connector sends
 * and answers in pages, as Gmail does. Its sender search is as loose as a
 * search may be: it also finds a longer address that contains the one asked for.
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
    if (pathname.endsWith("/threads/t-1")) return { messages: [] };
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
      const start = Number(searchParams.get("pageToken") ?? 0);
      const end = start + Number(searchParams.get("maxResults"));
      const messages = found.slice(start, end).map(({ id }) => ({ id, threadId: "t-2" }));
      return {
        ...(messages.length ? { messages } : {}),
        ...(end < found.length ? { nextPageToken: String(end) } : {}),
      };
    }
    const mail = mails.find(({ id }) => pathname.endsWith(`/messages/${id}`));
    if (!mail) throw new Error("Requested entity was not found.");
    return {
      id: mail.id,
      threadId: "t-2",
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

const lookFor = (recipientEmail: string, providerThreadId?: string) =>
  gmailEmailConnector.findReply({ recipientEmail, providerThreadId, sentAfter: SENT_AFTER, userId: "u1" });

/** Mails the sender search finds although another person sent them. */
const fromSomebodyElse = (count: number): Mail[] =>
  Array.from({ length: count }, (_, i) => ({ ...ANSWER, id: `other-${i}`, from: "Ada <ada@example.org.uk>" }));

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

  it("finds none in a mail from before the given time", async () => {
    registerGmailConnector(mailboxWith([{ ...ANSWER, at: "2026-01-09T08:00:00.000Z" }]));
    expect(await lookFor("ada@example.org")).toBeNull();
  });

  it("finds none in a mail in time that somebody else sent", async () => {
    registerGmailConnector(mailboxWith(fromSomebodyElse(1)));
    expect(await lookFor("ada@example.org")).toBeNull();
    expect(await lookFor("ada@example.org.uk")).toMatchObject({ fromEmail: "ada@example.org.uk" });
  });

  it("finds an answer behind a full page of mails that somebody else sent", async () => {
    registerGmailConnector(mailboxWith([...fromSomebodyElse(10), ANSWER]));
    expect(await lookFor("ada@example.org")).toMatchObject({ receivedAt: ANSWER.at });
  });

  it("fails, and does not report none, when more is left than it reads", async () => {
    registerGmailConnector(mailboxWith([...fromSomebodyElse(100), ANSWER]));
    await expect(lookFor("ada@example.org")).rejects.toThrow(/cannot tell/);
  });
});

describe("findReply with a conversation id whose conversation holds no answer", () => {
  it("still finds a mail to the main address", async () => {
    registerGmailConnector(mailboxWith([{ ...ANSWER, to: "me@example.com" }]));
    expect(await lookFor("ada@example.org", "t-1")).toMatchObject({ receivedAt: ANSWER.at });
  });

  it("does not take a mail to another address, or one in the bin, for the reply", async () => {
    registerGmailConnector(mailboxWith([ANSWER, { ...ANSWER, id: "m-2", to: "me@example.com", trashed: true }]));
    expect(await lookFor("ada@example.org", "t-1")).toBeNull();
  });

  it("reads one page only", async () => {
    const deps = mailboxWith(fromSomebodyElse(20).map((mail) => ({ ...mail, to: "me@example.com" })));
    registerGmailConnector(deps);
    expect(await lookFor("ada@example.org", "t-1")).toBeNull();
    const urls = vi.mocked(deps.oauth.apiFetch).mock.calls.map(([{ url }]) => url);
    expect(urls.filter((url) => url.includes("/messages?"))).toHaveLength(1);
  });
});
