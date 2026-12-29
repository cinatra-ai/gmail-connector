/**
 * The email provider acts on the mailbox of the person the caller names, and on
 * no other. The email connector builds that id from the trusted actor of the
 * call; this connector registers no tool of its own that sends or reads mail.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { registerGmailConnector, _resetGmailDepsForTests, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";

vi.mock("server-only", () => ({}));

const MAIL = { to: ["dest@example.com"], subject: "s", textBody: "b" };

const refreshMock = vi.fn(async (_input?: { userId?: string; connectorKey?: string }) => ({
  accessToken: "t",
  accountEmail: "me@example.com",
}));
const apiFetchMock = vi.fn(async (input: { url: string }, _options?: { userId?: string }) => {
  if (input.url.includes("/messages/send")) return { id: "msg-1", threadId: "th-1" };
  return { payload: { headers: [{ name: "Message-ID", value: "<abc@mail>" }] }, messages: [] };
});
const savedConnectionMock = vi.fn((_connectorKey: string, _options?: { userId?: string }) => ({
  providerConfigKey: "k",
  connectionId: "c",
  email: "me@example.com",
}));

function stubDeps(): GmailConnectorDeps {
  return {
    readConnectorConfigFromDatabase: vi.fn((_id: string, fallback: unknown) => fallback) as never,
    writeConnectorConfigToDatabase: vi.fn(),
    nango: {
      getPrimarySavedConnection: savedConnectionMock as never,
      clearConnectionRecords: vi.fn(async () => undefined),
    },
    oauth: {
      getStatus: vi.fn(async () => ({ status: "connected" as const, accountEmail: "me@example.com" })),
      apiFetch: apiFetchMock as never,
      refreshAccessTokenIfNeeded: refreshMock,
    },
    requireSessionUserId: vi.fn(async () => "should-not-be-used"),
  };
}

/** The scopes in which the saved connection, and so the sender address, was read. */
function savedConnectionScopes(): unknown[] {
  return savedConnectionMock.mock.calls.map((call) => call[1]);
}

/** Every userId that reached the authenticated OAuth surface (refresh + apiFetch). */
function scopedUserIds(): Array<string | undefined> {
  const ids: Array<string | undefined> = [];
  for (const call of refreshMock.mock.calls) ids.push(call[0]?.userId);
  for (const call of apiFetchMock.mock.calls) ids.push(call[1]?.userId);
  return ids;
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetGmailDepsForTests();
  registerGmailConnector(stubDeps());
});

describe("the Gmail provider acts on the named person's mailbox", () => {
  it("sends from it", async () => {
    await gmailEmailConnector.send(MAIL, { userId: "trusted-user" });
    const ids = scopedUserIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id === "trusted-user")).toBe(true);
    expect(savedConnectionScopes()).toEqual([{ scope: "user", userId: "trusted-user" }]);
  });

  it("looks for an answer in it", async () => {
    await gmailEmailConnector.findReply({ recipientEmail: "dest@example.com", userId: "trusted-user" });
    const ids = scopedUserIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id === "trusted-user")).toBe(true);
  });

  it("uses the app connection when no person is named", async () => {
    await gmailEmailConnector.send(MAIL);
    const ids = scopedUserIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id === undefined)).toBe(true);
  });
});
