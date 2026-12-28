import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { gmailEmailConnector } from "../email-connector";
import { createGmailPrimitiveHandlers } from "../mcp/handlers";

vi.mock("server-only", () => ({}));

// An error after Gmail accepts a mail could cause the caller to send it again.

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
      apiFetch: ({ url }: { url: string }, options?: Options) => {
        if (!url.endsWith("/messages/send")) return Promise.resolve(read(options));
        posts += 1;
        return Promise.resolve(send());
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
  vi.useRealTimers();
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
    vi.useFakeTimers();
    useGmail(() => SENT, () => messageId("<a@mail>"));
    expect(await send()).toEqual({
      providerId: "gmail",
      providerMessageId: "m-1",
      providerThreadId: "t-1",
      internetMessageId: "<a@mail>",
      sentAt: expect.any(String),
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ["fails", fails],
    ["throws immediately", () => { throw new Error("quota"); }],
    ["has no content", () => null],
    ["has another form", () => ({ payload: { headers: "none" } })],
    ["holds an empty header entry", () => ({ payload: { headers: [null] } })],
    ["names no Message-ID", () => ({ payload: { headers: [] } })],
    ["names a blank Message-ID", () => messageId(" ")],
    ["names a Message-ID that is no text", () => messageId(7)],
  ])("is reported as sent, once, when the reading of its Message-ID %s", async (_what, read) => {
    vi.useFakeTimers();
    useGmail(() => SENT, read);
    const receipt = await send();
    expect(vi.getTimerCount()).toBe(0);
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

  it.each(["never settles", "rejects late", "answers late"])(
    "returns a receipt after ten seconds when the Message-ID read %s",
    async (outcome) => {
      vi.useFakeTimers();
      let signal: AbortSignal | undefined;
      useGmail(() => SENT, (options) => {
        signal = options?.signal;
        return new Promise((resolve, reject) => {
          if (outcome === "rejects late") setTimeout(() => reject(new Error("quota")), 10_001);
          if (outcome === "answers late") setTimeout(() => resolve(messageId("<late@mail>")), 10_001);
        });
      });

      const finished = vi.fn();
      void send().then(finished, finished);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(finished).not.toHaveBeenCalled();
      expect(signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(finished).toHaveBeenCalledWith({
        providerId: "gmail",
        providerMessageId: "m-1",
        providerThreadId: "t-1",
        sentAt: expect.any(String),
      });
      expect(finished.mock.calls[0][0]).not.toHaveProperty("internetMessageId");
      expect(signal?.aborted).toBe(true);
      expect(posts).toBe(1);
      expect(warn.mock.calls).toEqual([
        ["[gmail-connector] the Message-ID of a sent email could not be read (send succeeded)"],
      ]);

      // Let late reads settle while Vitest still checks for unhandled rejections.
      await vi.advanceTimersByTimeAsync(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(posts).toBe(1);
    },
  );

  it.each([
    ["has no content", null],
    ["names no message", {}],
    ["has a numeric id", { id: 7 }],
    ["has a blank id", { id: "  " }],
  ])("is reported as sent, with a blank message id, when the answer to the send %s", async (_what, answer) => {
    const read = vi.fn();
    useGmail(() => answer, read);
    expect(await send()).toEqual({ providerId: "gmail", providerMessageId: "", sentAt: expect.any(String) });
    expect(posts).toBe(1);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([7, "  "])("reads the Message-ID but omits an invalid thread id %j", async (threadId) => {
    const read = vi.fn(() => messageId("<a@mail>"));
    useGmail(() => ({ id: SENT.id, threadId }), read);
    const receipt = await send();
    expect(receipt).toEqual({
      providerId: "gmail",
      providerMessageId: "m-1",
      internetMessageId: "<a@mail>",
      sentAt: expect.any(String),
    });
    expect(receipt).not.toHaveProperty("providerThreadId");
    expect(read).toHaveBeenCalledTimes(1);
    expect(posts).toBe(1);
  });

  it("is an error only when Gmail refuses the send itself", async () => {
    const read = vi.fn();
    useGmail(() => {
      throw Object.assign(new Error("quota"), { status: 403 });
    }, read);
    await expect(send()).rejects.toThrow("quota");
    expect(posts).toBe(1);
    expect(read).not.toHaveBeenCalled();
  });
});
