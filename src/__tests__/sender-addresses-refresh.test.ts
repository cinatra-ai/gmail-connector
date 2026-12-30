// The refresh of the sender addresses: which address of the Gmail API it reads, what it keeps and for
// whom, and that an answer without a sender address leaves the kept ones as they are.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { refreshGmailSendAsAddresses, refreshUserGmailSendAsAddresses } from "../index";
import { register } from "../register";

vi.mock("server-only", () => ({}));

const KEPT = { sendAsAddresses: ["old@example.com"], sendAsAliases: [{ email: "old@example.com" }], sendAsSyncedAt: "2026-01-01T00:00:00.000Z" };
let asked: unknown[][];
let answer: () => unknown;
let rows: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-02T03:04:05.678Z") });
  asked = [];
  rows = { gmail: KEPT, "gmail_user:u-1": KEPT, "gmail_user:u-2": KEPT };
  answer = () => ({
    sendAs: [
      { sendAsEmail: "mailbox@example.com", displayName: "Ada", isPrimary: true },
      { sendAsEmail: "sales@example.com", verificationStatus: "accepted" },
      { sendAsEmail: "new@example.com", verificationStatus: "pending" },
    ],
  });
  useDeps();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  _resetGmailDepsForTests();
});

function useDeps() {
  registerGmailConnector({
    readConnectorConfigFromDatabase: (id: string, fallback: unknown) => rows[id] ?? fallback,
    writeConnectorConfigToDatabase: (id: string, value: unknown) => { rows[id] = value; },
    oauth: { apiFetch: async (...args: unknown[]) => { asked.push(args); return answer(); } },
  } as unknown as GmailConnectorDeps);
}

const request = { url: "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs", method: undefined, body: undefined };
const READ = {
  sendAsAddresses: ["mailbox@example.com", "sales@example.com"],
  sendAsAliases: [{ email: "mailbox@example.com", displayName: "Ada" }, { email: "sales@example.com", displayName: undefined }],
  sendAsSyncedAt: "2026-01-02T03:04:05.678Z",
};

it("reads the documented address and keeps the verified addresses for this person alone", async () => {
  expect(await refreshUserGmailSendAsAddresses("u-1")).toStrictEqual(READ.sendAsAliases);
  expect(asked).toStrictEqual([[request, { userId: "u-1", connectorKey: "gmail" }]]);
  expect(rows).toStrictEqual({ gmail: KEPT, "gmail_user:u-1": READ, "gmail_user:u-2": KEPT });
});

it("reads the documented address and keeps the verified addresses for the shared account", async () => {
  expect(await refreshGmailSendAsAddresses()).toStrictEqual(READ.sendAsAliases);
  expect(asked).toStrictEqual([[request, undefined]]);
  expect(rows).toStrictEqual({ gmail: READ, "gmail_user:u-1": KEPT, "gmail_user:u-2": KEPT });
});

it("keeps the stored addresses when an answer names no sender address", async () => {
  for (const other of [{}, null, { sendAs: null }, { sendAs: {} }, { sendAs: [] }, { sendAs: [{}] }, { sendAs: [null] },
    { sendAs: [{ sendAsEmail: " ", isPrimary: true }] }, { sendAs: [{ sendAsEmail: "new@example.com", verificationStatus: "pending" }] }]) {
    answer = () => other;
    await expect(refreshUserGmailSendAsAddresses("u-1"), JSON.stringify(other)).rejects.toThrow();
    await expect(refreshGmailSendAsAddresses(), JSON.stringify(other)).rejects.toThrow();
  }
  expect(rows).toStrictEqual({ gmail: KEPT, "gmail_user:u-1": KEPT, "gmail_user:u-2": KEPT });
});

it("names the connector and the kind of failure in the log when the refresh after a save fails, and nothing of the answer", async () => {
  const providers = new Map<string, { run(input: { userId?: string }): Promise<void> }>();
  register({ capabilities: { registerProvider: (id: string, { impl }: { impl: never }) => providers.set(id, impl), resolveProviders: () => [] } } as unknown as ExtensionHostContext);
  useDeps();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  answer = () => { throw Object.assign(new Error("mailbox@example.com may not"), { status: 403, reason: "insufficientPermissions" }); };
  await expect(providers.get("nango-connection-saved")!.run({ userId: "u-1" })).rejects.toThrow();
  expect(log.mock.calls).toStrictEqual([["[gmail-connector] the sender addresses were not read after a save: scope-missing"]]);
  expect(rows["gmail_user:u-1"]).toStrictEqual(KEPT);
});
