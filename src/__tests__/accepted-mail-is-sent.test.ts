import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";
import { createGmailPrimitiveHandlers } from "../mcp/handlers";

vi.mock("server-only", () => ({}));

// cinatra#7121: a mail Gmail accepted has left. Whatever happens afterwards, the
// send never becomes an error: the caller would send the same mail again.

const MAIL = { to: ["ada@example.com"], subject: "Hello", textBody: "Body" };
const SENT = { id: "m-1", threadId: "t-1" };
const messageId = (value: unknown) => ({ payload: { headers: [{ name: "Message-Id", value }] } });
const fails = async (): Promise<never> => {
  throw new Error("quota of mailbox@example.com exceeded");
};

type Options = { userId?: string; signal?: AbortSignal };
let posts = 0;

/** A mailbox whose Gmail answers the send and the later reading as given. */
function useGmail(send: () => unknown, read: (options?: Options) => unknown): void {
  registerGmailConnector({
    readConnectorConfigFromDatabase: (_id: string, fallback: unknown) => fallback,
    writeConnectorConfigToDatabase: vi.fn(),
    nango: {
      getPrimarySavedConnection: () => ({ connectionId: "c-1", email: "mailbox@example.com" }),
      clearConnectionRecords: vi.fn(),
    },
    oauth: {
      getStatus: vi.fn(),
      refreshAccessTokenIfNeeded: async () => ({ accessToken: "t", accountEmail: "mailbox@example.com" }),
      apiFetch: async ({ url }: { url: string }, options?: Options) => {
        if (!url.endsWith("/messages/send")) return read(options);
        posts += 1;
        return send();
      },
    },
    requireSessionUserId: vi.fn(),
  } as unknown as GmailConnectorDeps);
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  posts = 0;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  _resetGmailDepsForTests();
});

const ROADS: Array<[string, () => Promise<unknown>]> = [
  ["the email provider", () => gmailEmailConnector.send(MAIL, { userId: "u-1" })],
  [
    "the gmail_email_send tool",
    () =>
      createGmailPrimitiveHandlers().gmail_email_send({
        primitiveName: "gmail_email_send",
        input: MAIL,
        actor: { userId: "u-1" },
        mode: "deterministic",
      } as never),
  ],
];

describe.each(ROADS)("a mail Gmail accepted, sent through %s", (_road, send) => {
  it("is reported with its Message-ID", async () => {
    useGmail(() => SENT, () => messageId("<a@mail>"));
    expect(await send()).toEqual({
      providerId: "gmail",
      providerMessageId: "m-1",
      providerThreadId: "t-1",
      internetMessageId: "<a@mail>",
      sentAt: expect.any(String),
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ["fails", fails],
    ["has no content", () => null],
    ["has another form", () => ({ payload: { headers: "none" } })],
    ["holds an empty header entry", () => ({ payload: { headers: [null] } })],
    ["names no Message-ID", () => ({ payload: { headers: [] } })],
    ["names a blank Message-ID", () => messageId(" ")],
    ["names a Message-ID that is no text", () => messageId(7)],
  ])("is reported as sent, once, when the reading of its Message-ID %s", async (_what, read) => {
    useGmail(() => SENT, read);
    const receipt = await send();
    expect(receipt).toEqual({
      providerId: "gmail",
      providerMessageId: "m-1",
      providerThreadId: "t-1",
      sentAt: expect.any(String),
    });
    expect(receipt).not.toHaveProperty("internetMessageId");
    expect(posts).toBe(1);
    // The log says so without the text of the error, which can hold an address.
    expect(warn.mock.calls).toEqual([
      ["[gmail-connector] the Message-ID of a sent email could not be read (send succeeded)"],
    ]);
  });

  it("is reported as sent when the reading of its Message-ID does not end", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    useGmail(
      () => SENT,
      (options) => (options?.signal?.aborted ? fails() : new Promise(() => {})),
    );
    expect(await send()).toMatchObject({ providerMessageId: "m-1" });
    expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000);
  });

  it.each([
    ["has no content", null],
    ["names no message", {}],
  ])("is reported as sent, with a blank message id, when the answer to the send %s", async (_what, answer) => {
    const read = vi.fn();
    useGmail(() => answer, read);
    expect(await send()).toEqual({ providerId: "gmail", providerMessageId: "", sentAt: expect.any(String) });
    expect(posts).toBe(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("is an error only when Gmail refuses the send itself", async () => {
    const read = vi.fn();
    useGmail(fails, read);
    await expect(send()).rejects.toThrow("quota");
    expect(posts).toBe(1);
    expect(read).not.toHaveBeenCalled();
  });
});
