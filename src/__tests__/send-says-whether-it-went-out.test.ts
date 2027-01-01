import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";

vi.mock("server-only", () => ({}));

// A caller that cannot tell a refused send from one that may be out either
// sends a mail twice or never sends it.

const MAIL = { to: ["ada@example.com"], subject: "Hello", textBody: "Body" };

type Mailbox = {
  send?: () => unknown;
  sendAs?: () => unknown;
  token?: () => unknown;
  connection?: unknown;
  development?: unknown;
};
let posts = 0;

function useGmail({ send, sendAs, token, connection, development }: Mailbox): void {
  posts = 0;
  registerGmailConnector({
    readConnectorConfigFromDatabase: (id: string, fallback: unknown) =>
      id === "email-system-development" && development ? development : fallback,
    writeConnectorConfigToDatabase: vi.fn(),
    nango: {
      getPrimarySavedConnection: () =>
        connection === undefined ? { connectionId: "c-1", email: "mailbox@example.com" } : connection,
      clearConnectionRecords: vi.fn(),
    },
    oauth: {
      getStatus: vi.fn(),
      refreshAccessTokenIfNeeded: async () =>
        token ? token() : { accessToken: "t", accountEmail: connection === null ? "" : "mailbox@example.com" },
      apiFetch: async ({ url }: { url: string }) => {
        if (url.endsWith("/settings/sendAs")) return sendAs ? sendAs() : { sendAs: [] };
        if (!url.endsWith("/messages/send")) return { payload: { headers: [] } };
        posts += 1;
        return send ? send() : { id: "m-1" };
      },
    },
    requireSessionUserId: vi.fn(),
  } as unknown as GmailConnectorDeps);
}

const failWith = (message: string, status?: number) => (): never => {
  throw Object.assign(new Error(message), status === undefined ? {} : { status });
};
const send = (message = MAIL as Record<string, unknown>) =>
  gmailEmailConnector.send(message as typeof MAIL, { userId: "u-1" }).then(
    () => {
      throw new Error("the send did not fail");
    },
    (error: Error & { code?: string; status?: number }) => error,
  );

afterEach(() => {
  vi.restoreAllMocks();
  _resetGmailDepsForTests();
});

describe("a failure before the send request is a refusal", () => {
  it.each<[string, Mailbox, Record<string, unknown>, string]>([
    ["no token", { token: failWith("Google account is not connected.") }, MAIL, "Google account is not connected."],
    ["no sender account", { connection: null }, MAIL, "No Gmail sender account is connected."],
    ["a sender the account cannot use", {}, { ...MAIL, fromEmail: "other@example.com" }, "cannot send as other@example.com"],
    [
      "development mode without an override recipient",
      { development: { developmentModeEnabled: true } },
      MAIL,
      "no override recipient email is configured",
    ],
  ])("%s", async (_case, mailbox, message, text) => {
    useGmail(mailbox);
    const error = await send(message);
    expect(error.message).toContain(text);
    expect(error.code).toBe("tool_error");
    expect(posts).toBe(0);
  });
});

// The email connector answers "no email was sent" from the HTTP status of the
// error that a send throws, so a refusal that loses the status is not answered.
describe("a refusal keeps the HTTP status of the failed call", () => {
  it.each([400, 403])("after HTTP %i for the send request", async (status) => {
    useGmail({ send: failWith("Invalid To header", status) });
    expect((await send()).status).toBe(status);
  });

  it("after HTTP 401 before the send request", async () => {
    useGmail({ token: failWith("Invalid Credentials", 401) });
    expect((await send()).status).toBe(401);
    expect(posts).toBe(0);
  });

  it("after HTTP 403 for the read of the sender addresses", async () => {
    useGmail({ sendAs: failWith("Insufficient Permission", 403) });
    const error = await send({ ...MAIL, fromEmail: "other@example.com" });
    expect(error.message).toContain("verify Gmail send-as aliases");
    expect(error.status).toBe(403);
    expect(posts).toBe(0);
  });
});

describe("a failed send request", () => {
  it.each([400, 401, 403, 404, 413])("is a refusal when Gmail answered HTTP %i", async (status) => {
    useGmail({ send: failWith("Invalid To header", status) });
    const error = await send();
    expect(error.message).toBe(`Gmail refused the email (HTTP ${status}), so nothing was sent: Invalid To header`);
    expect(error.code).toBe("tool_error");
    expect(posts).toBe(1);
  });

  it.each<[string, number | undefined]>([
    ["no answer", undefined],
    ["HTTP 408", 408],
    ["HTTP 409", 409],
    ["HTTP 425", 425],
    ["HTTP 429", 429],
    ["HTTP 500", 500],
    ["HTTP 503", 503],
  ])("is not known after %s", async (_case, status) => {
    useGmail({ send: failWith("fetch failed", status) });
    const error = await send();
    expect(error.message).toBe(
      "Gmail did not confirm the send, so the email may be out. Check the Sent folder of the mailbox before you send it again.",
    );
    expect(error.code).toBeUndefined();
    expect(error.status).toBeUndefined();
    expect(posts).toBe(1);
  });
});
