// The refresh of the sender addresses: which address of the Gmail API it reads, what it keeps and for
// whom, and that an answer without a sender address leaves the kept ones as they are.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";

import { _resetGmailDepsForTests, registerGmailConnector, type GmailConnectorDeps } from "../deps";
import { refreshGmailSendAsAddresses, refreshUserGmailSendAsAddresses } from "../index";
import { register } from "../register";

vi.mock("server-only", () => ({}));

/** What each account has before a refresh: every one its own, so that a copy from one to another shows. */
const stored = (name: string) => ({ sendAsAddresses: [`${name}@example.com`], sendAsAliases: [{ email: `${name}@example.com` }], sendAsSyncedAt: "2026-01-01T00:00:00.000Z" });
const KEPT = { gmail: stored("old-shared"), "gmail_user:u-1": stored("old-one"), "gmail_user:u-2": stored("old-two") };
let asked: unknown[][];
let answer: () => unknown;
let rows: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-02T03:04:05.678Z") });
  asked = [];
  rows = structuredClone(KEPT);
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
  expect(rows).toStrictEqual({ ...KEPT, "gmail_user:u-1": READ });
});

it("reads the documented address and keeps the verified addresses for the shared account", async () => {
  expect(await refreshGmailSendAsAddresses()).toStrictEqual(READ.sendAsAliases);
  expect(asked).toStrictEqual([[request, undefined]]);
  expect(rows).toStrictEqual({ ...KEPT, gmail: READ });
});

const SHAPE = new Error("Gmail did not return the sender addresses of the mailbox.");
const NONE = new Error("Gmail did not return a sender address of the mailbox.");
const primary = { sendAsEmail: "mailbox@example.com", displayName: "Ada", isPrimary: true };
const alias = { sendAsEmail: "sales@example.com", displayName: "Sales", isPrimary: false, verificationStatus: "accepted" };

/** What stays or comes under both keys after an answer: the lists, or the error and the kept ones. */
async function expectAfter(given: unknown, expected: Error | { email: string; displayName?: string }[], what: string) {
  rows = structuredClone(KEPT);
  answer = () => given;
  for (const refresh of [() => refreshUserGmailSendAsAddresses("u-1"), refreshGmailSendAsAddresses]) {
    if (expected instanceof Error) await expect(refresh(), what).rejects.toStrictEqual(expected);
    else expect(await refresh(), what).toEqual(expected);
  }
  if (expected instanceof Error) return expect(rows, what).toStrictEqual(KEPT);
  const row = { sendAsAddresses: expected.map(({ email }) => email), sendAsAliases: expected, sendAsSyncedAt: READ.sendAsSyncedAt };
  expect(rows, what).toEqual({ ...KEPT, gmail: row, "gmail_user:u-1": row });
}

it("keeps the stored addresses when an answer has another shape or names no address to send from", async () => {
  for (const other of [undefined, null, "text", 7, [], {}, { sendAs: null }, { sendAs: {} }, { sendAs: "mailbox@example.com" }]) await expectAfter(other, SHAPE, JSON.stringify(other));
  for (const entry of [undefined, null, "mailbox@example.com", 7, true, [], {}]) {
    await expectAfter({ sendAs: [entry] }, SHAPE, JSON.stringify(entry));
    await expectAfter({ sendAs: [primary, entry] }, SHAPE, JSON.stringify(entry));
  }
  await expectAfter({ sendAs: [] }, NONE, "an empty list");
  await expectAfter({ sendAs: [{ ...alias, verificationStatus: "pending" }] }, NONE, "an alias that is not verified alone");
});

// What each field that is read may hold, as Google documents it. "sent": Gmail sends from the alias.
// "kept out": the entry is right, and Gmail does not send from it. "refused": the whole answer is.
const missing = undefined;
const FIELDS: Record<string, [value: unknown, outcome: "sent" | "kept out" | "refused", name?: string, email?: string][]> = {
  // Always there. Its capitals are no fixed word: it is kept as Gmail writes it.
  sendAsEmail: [["sales@example.com", "sent", "Sales"], [" sales@example.com ", "sent", "Sales"], ["Sales@Example.com", "sent", "Sales", "Sales@Example.com"], [missing, "refused"], [null, "refused"], [["sales@example.com"], "refused"], [{}, "refused"], [7, "refused"], [true, "refused"], ["", "refused"], [" \n", "refused"]],
  // Can be absent or empty: Gmail then shows the name of the primary address.
  displayName: [["Sales", "sent", "Sales"], [missing, "sent"], ["", "sent"], [" \n", "sent"], [null, "refused"], [["Sales"], "refused"], [{}, "refused"], [7, "refused"], [true, "refused"]],
  // Can be absent; only true makes an address the primary one.
  isPrimary: [[false, "sent", "Sales"], [true, "sent", "Sales"], [missing, "sent", "Sales"], [null, "refused"], [[true], "refused"], [{}, "refused"], [1, "refused"], ["true", "refused"], ["True", "refused"], ["", "refused"], [" ", "refused"]],
  // Absent for the primary address; an alias without it is not known to be verified. One of three words, exactly as written.
  verificationStatus: [["accepted", "sent", "Sales"], ["pending", "kept out"], ["verificationStatusUnspecified", "kept out"], [missing, "kept out"],
    ["Accepted", "refused"], ["ACCEPTED", "refused"], [" accepted", "refused"], ["Pending", "refused"], ["VERIFICATION_STATUS_UNSPECIFIED", "refused"], ["made-up", "refused"],
    [null, "refused"], [["accepted"], "refused"], [{}, "refused"], [7, "refused"], [true, "refused"], ["", "refused"], [" ", "refused"]],
  // Not read, so nothing in it is refused.
  isDefault: [[true, "sent", "Sales"], [missing, "sent", "Sales"], [null, "sent", "Sales"], [["made up"], "sent", "Sales"]],
};

it.each(Object.keys(FIELDS))("looks at %s of each entry before anything is converted", async (field) => {
  for (const [value, outcome, name, email = "sales@example.com"] of FIELDS[field]) {
    const entry = Object.fromEntries(Object.entries({ ...alias, [field]: value }).filter(([, one]) => one !== missing));
    const kept = [{ email: "mailbox@example.com", displayName: "Ada" }, ...(outcome === "sent" ? [{ email, displayName: name }] : [])];
    await expectAfter({ sendAs: [primary, entry] }, outcome === "refused" ? SHAPE : kept, JSON.stringify({ [field]: value }));
    await expectAfter({ sendAs: [entry, primary] }, outcome === "refused" ? SHAPE : kept, JSON.stringify({ [field]: value }));
  }
});

it("the primary address needs no verification status and no name", async () => {
  await expectAfter({ sendAs: [{ sendAsEmail: "mailbox@example.com", isPrimary: true }] }, [{ email: "mailbox@example.com", displayName: undefined }], "bare");
  await expectAfter({ sendAs: [{ ...primary, verificationStatus: null }] }, SHAPE, "a status that is null");
});

it("names the connector and the kind of failure in the log when the refresh after a save fails, and nothing of the answer", async () => {
  const providers = new Map<string, { run(input: { userId?: string }): Promise<void> }>();
  register({ capabilities: { registerProvider: (id: string, { impl }: { impl: never }) => providers.set(id, impl), resolveProviders: () => [] } } as unknown as ExtensionHostContext);
  useDeps();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = Object.assign(new Error("mailbox@example.com may not"), { status: 403, reason: "insufficientPermissions" });
  answer = () => { throw error; };
  await expect(providers.get("nango-connection-saved")!.run({ userId: "u-1" })).rejects.toBe(error);
  expect(log.mock.calls).toStrictEqual([["[gmail-connector] the sender addresses were not read after a save: scope-missing"]]);
  expect(rows).toStrictEqual(KEPT);
});
