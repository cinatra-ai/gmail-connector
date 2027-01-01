import type { EmailConnectorDefinition } from "@cinatra-ai/sdk-extensions";
// Host-coupled runtime surfaces (`@/lib/database` connector-config, Google
// OAuth, Nango connection storage) are resolved through injected deps via
// getGmailDeps(). Boot wires concrete impls via registerGmailConnector(deps)
// in src/lib/register-transport-connectors.ts so this connector carries NO
// non-SDK `@cinatra-ai/*` code dependency (SDK-only decouple).
import { getGmailDeps } from "./deps";
import { base64UrlEncode, parseEmailAddress } from "./mail-text";
import { beforeSend, sendRequestError } from "./send-refusal";
// Generic email types live in `@cinatra-ai/sdk-extensions/email-contract`, the
// provider-neutral contract package.
import type { EmailReplyMatch, EmailSendReceipt, EmailSystemMessage } from "@cinatra-ai/sdk-extensions/email-contract";

type GmailConnectorSettings = {
  sendAsAddresses?: string[];
  sendAsAliases?: Array<{
    email: string;
    displayName?: string;
  }>;
  sendAsSyncedAt?: string;
};

function getSettingsConnectorId(userId?: string) {
  return userId ? `gmail_user:${userId}` : "gmail";
}

export type GmailSendAsAlias = {
  email: string;
  displayName?: string;
};

// gmailAPIConnector lives in ./definition.ts to break the index.ts <->
// email-connector.ts circular-dep TDZ at server boot. Re-exported here so the
// existing public surface
// (consumers importing from @cinatra-ai/gmail-connector) is unchanged.
export { gmailAPIConnector } from "./definition";

function readSettings(userId?: string) {
  const deps = getGmailDeps();
  const connectorId = getSettingsConnectorId(userId);
  const current = deps.readConnectorConfigFromDatabase<GmailConnectorSettings>(connectorId, {});
  const legacy = deps.readConnectorConfigFromDatabase<{
    sendAsAddresses?: string[];
    sendAsSyncedAt?: string;
  }>(connectorId, {});
  return {
    sendAsAddresses: current.sendAsAddresses ?? legacy.sendAsAddresses,
    sendAsAliases: current.sendAsAliases ?? [],
    sendAsSyncedAt: current.sendAsSyncedAt ?? legacy.sendAsSyncedAt,
  };
}

function writeSettings(value: GmailConnectorSettings, userId?: string) {
  const deps = getGmailDeps();
  deps.writeConnectorConfigToDatabase(getSettingsConnectorId(userId), value);
}

function sanitizeHeaderValue(value: string) {
  return value.replace(/\r?\n|\r/g, " ").trim();
}

function encodeMimeHeader(value: string) {
  const sanitized = sanitizeHeaderValue(value);
  if (!sanitized) {
    return "";
  }
  if (/^[\x20-\x7E]*$/.test(sanitized)) {
    return sanitized;
  }
  return `=?UTF-8?B?${Buffer.from(sanitized, "utf8").toString("base64")}?=`;
}

function formatMailboxHeader(displayName: string | undefined, email: string) {
  const normalizedEmail = sanitizeHeaderValue(email);
  const normalizedDisplayName = sanitizeHeaderValue(String(displayName ?? ""));
  if (!normalizedDisplayName) {
    return normalizedEmail;
  }
  return `${encodeMimeHeader(normalizedDisplayName)} <${normalizedEmail}>`;
}

async function gmailFetch<T>(input: {
  pathname: string;
  method?: string;
  body?: unknown;
  userId?: string;
  signal?: AbortSignal;
}) {
  const { userId, signal } = input;
  const options = {
    ...(userId ? { userId, connectorKey: "gmail" as const } : {}),
    ...(signal ? { signal } : {}),
  };
  return getGmailDeps().oauth.apiFetch<T>({
    url: `https://gmail.googleapis.com/gmail/v1/users/me${input.pathname}`,
    method: input.method,
    body: input.body,
  }, Object.keys(options).length > 0 ? options : undefined);
}

/** How long a finished send waits for the Message-ID of its mail. */
const MESSAGE_ID_READ_MS = 10_000;

/**
 * The Message-ID of a mail that has left, or undefined when it cannot be read.
 * It never rejects and it ends in time: an error here would make a sent mail
 * look unsent, and the caller would send it again.
 */
async function readSentMessageId(messageId: string, userId?: string): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const controller = new AbortController();
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
        controller.abort();
      }, MESSAGE_ID_READ_MS);
    });
    const read = gmailFetch<{
      payload?: {
        headers?: Array<{ name?: string; value?: string }>;
      };
    }>({
      pathname: `/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=Message-ID`,
      userId,
      signal: controller.signal,
    }).then(({ payload }) => payload?.headers?.find(
      (header) => String(header.name ?? "").toLowerCase() === "message-id",
    )?.value);
    const value = await Promise.race([read, timeout]);
    if (typeof value === "string" && value.trim()) return value;
  } catch {
    // The error may contain an address.
  } finally {
    clearTimeout(timer);
  }
  console.warn("[gmail-connector] the Message-ID of a sent email could not be read (send succeeded)");
  return undefined;
}

async function getMessageMetadata(messageId: string, userId?: string) {
  return gmailFetch<{
    id?: string;
    threadId?: string;
    internalDate?: string;
    snippet?: string;
    payload?: {
      headers?: Array<{ name?: string; value?: string }>;
    };
  }>({
    pathname: `/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Message-ID`,
    userId,
  });
}

/** The values that Google documents, compared as they are written. */
const VERIFICATION_STATUSES = ["accepted", "pending", "verificationStatusUnspecified"] as const;
type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** What this connector reads of an entry of `users.settings.sendAs`; its other fields are not looked at. */
type GmailSendAs = { sendAsEmail: string; displayName?: string; isPrimary?: boolean; verificationStatus?: VerificationStatus };

function normalizeSendAsAddresses(aliases: GmailSendAs[]) {
  return [...new Set(aliases.map((alias) => alias.sendAsEmail.trim()))].sort((left, right) => left.localeCompare(right));
}

function normalizeSendAsAliases(aliases: GmailSendAs[]): GmailSendAsAlias[] {
  return aliases
    .map((alias) => ({ email: alias.sendAsEmail.trim(), displayName: alias.displayName?.trim() || undefined }))
    .sort((left, right) => left.email.localeCompare(right.email));
}

/**
 * Whether an entry has the shape that Google documents, looked at before anything is converted. The address
 * is always there. The name can be absent or empty. Gmail states a verification status for custom "from"
 * aliases only, and whether an address is the primary one can be absent.
 */
function isGmailSendAs(entry: unknown): entry is GmailSendAs {
  if (typeof entry !== "object" || entry === null) return false;
  const { sendAsEmail, displayName, isPrimary, verificationStatus } = entry as Record<string, unknown>;
  return typeof sendAsEmail === "string" && sendAsEmail.trim() !== "" &&
    (displayName === undefined || typeof displayName === "string") &&
    (isPrimary === undefined || typeof isPrimary === "boolean") &&
    (verificationStatus === undefined || VERIFICATION_STATUSES.some((status) => status === verificationStatus));
}

/** The sender addresses of the mailbox, read from Gmail now. An answer of another shape, also of one entry, is an error. */
async function readGmailSendAs(userId?: string): Promise<GmailSendAs[]> {
  const sendAs = (await gmailFetch<{ sendAs?: unknown } | null>({ pathname: "/settings/sendAs", userId }))?.sendAs;
  if (!Array.isArray(sendAs) || !sendAs.every(isGmailSendAs)) throw new Error("Gmail did not return the sender addresses of the mailbox.");
  return sendAs;
}

/**
 * Whether Gmail sends from this address now. The Gmail API states a
 * verification status for custom "from" aliases only; the account has one
 * primary address, which has none and can always send.
 */
function canSendAs(alias: GmailSendAs) {
  return alias.isPrimary === true || alias.verificationStatus === "accepted";
}

/** The addresses the connected mailbox of this person can send from now. Rejects
 *  when Gmail does not say. The stored list is another one and is not used. */
export async function readGmailSenderAddresses(userId?: string): Promise<GmailSendAsAlias[]> {
  if ((await getGmailConnectorStatus(userId)).status !== "connected") return [];
  return normalizeSendAsAliases((await readGmailSendAs(userId)).filter(canSendAs));
}

async function resolveGmailFromEmail(requestedFromEmail?: string, userId?: string) {
  // The address of the mailbox itself is the one saved with the connection of
  // the person. The address in the token answer can be their Cinatra login,
  // which this mailbox need not be able to send from (cinatra#7121).
  const connectedAccountEmail = (await getGmailConnectorStatus(userId)).accountEmail;
  const normalizedRequestedFromEmail = parseEmailAddress(requestedFromEmail);

  if (
    connectedAccountEmail &&
    (!normalizedRequestedFromEmail || normalizedRequestedFromEmail === parseEmailAddress(connectedAccountEmail))
  ) {
    return connectedAccountEmail;
  }

  let aliases;
  try {
    aliases = await readGmailSendAs(userId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load Gmail send-as aliases.";
    throw Object.assign(
      new Error(
        `${message} Reconnect the Google account so Cinatra has permission to verify Gmail send-as aliases for the sender email.`,
      ),
      // A send refused here keeps the status of the failed read.
      { status: (error as { status?: unknown } | null | undefined)?.status },
    );
  }

  // Without a named sender, the primary address of the account sends.
  const matchingAlias = aliases.find((alias) =>
    normalizedRequestedFromEmail
      ? parseEmailAddress(alias.sendAsEmail) === normalizedRequestedFromEmail
      : alias.isPrimary === true,
  );

  if (!matchingAlias) {
    if (!normalizedRequestedFromEmail) return "";
    throw new Error(
      `The connected Gmail account cannot send as ${requestedFromEmail}. Add that address as a Gmail send-as alias first, then reconnect the Google account if needed.`,
    );
  }

  if (!canSendAs(matchingAlias)) {
    throw new Error(
      `The Gmail send-as alias ${requestedFromEmail} is not verified yet. Verify it in the Gmail settings before sending campaign emails.`,
    );
  }

  return matchingAlias.sendAsEmail;
}

export async function getGmailConnectorStatus(userId?: string) {
  const deps = getGmailDeps();
  if (userId) {
    const savedConnection =
      deps.nango.getPrimarySavedConnection("gmail", {
        scope: "user",
        userId,
      }) ??
      deps.nango.getPrimarySavedConnection("googleOAuth", {
        scope: "user",
        userId,
      });

    if (savedConnection) {
      return {
        status: "connected" as const,
        accountEmail: savedConnection.email,
        detail: `Connected${savedConnection.displayName ? ` as ${savedConnection.displayName}` : ""}.`,
      };
    }

    return {
      status: "not_connected" as const,
      accountEmail: undefined,
      detail: "Connect your Gmail account through Nango to send and monitor campaign emails.",
    };
  }

  return deps.oauth.getStatus();
}

export function getStoredGmailSendAsAddresses(userId?: string) {
  const settings = readSettings(userId);
  const aliases: GmailSendAsAlias[] =
    settings.sendAsAliases && settings.sendAsAliases.length > 0
      ? settings.sendAsAliases
      : (settings.sendAsAddresses ?? []).map((email) => ({ email }));
  return {
    addresses: settings.sendAsAddresses ?? [],
    aliases,
    syncedAt: settings.sendAsSyncedAt,
  };
}

// Chat user-context provider record for the host's generic capability
// registry (capability id "chat-user-context"). The CONNECTOR owns the
// section formatting; the chat runner just appends whatever the live
// providers return — it no longer imports this package by name. Registered
// at serverEntry activation (`register.ts`) and, transitionally, by the
// host's boot bridge; both registrations carry this record's packageName, so
// the registry idempotently dedupes. Structurally typed on purpose (no SDK
// type import needed — the host SDK contract is additive and lands with the
// host-side consumer): `{ packageName, impl: { buildSections } }`.
// `buildSections` is cheap + local by contract: it reads the already-synced
// send-as store; no network.
export const gmailChatUserContextProvider = {
  packageName: "@cinatra-ai/gmail-connector",
  impl: {
    buildSections({ userId }: { userId?: string }): string[] {
      const { aliases } = getStoredGmailSendAsAddresses(userId);
      if (aliases.length === 0) return [];
      const list = aliases
        .map((a) => (a.displayName ? `${a.displayName} <${a.email}>` : a.email))
        .join(", ");
      return [`Gmail send-as addresses: ${list}`];
    },
  },
};

// Email-sender-identities provider record (capability id
// "email-sender-identities", cinatra#151 Stage 4): the STRUCTURED counterpart
// of the chat-user-context contribution above. The host's HITL
// field-renderer-context loader (packages/agents server action) resolves the
// live providers and aggregates per-app sender identities instead of
// value-importing this package's `getStoredGmailSendAsAddresses`. The `app`
// discriminator is the provider-agnostic app slug ("gmail" — NOT a package
// name); `getSenderIdentities` is cheap + local by contract (reads the
// already-synced send-as store; no network). Structurally typed on purpose
// (no SDK type import needed — the host SDK contract is additive and lands
// with the host-side consumer).
export const gmailSenderIdentitiesProvider = {
  packageName: "@cinatra-ai/gmail-connector",
  impl: {
    app: "gmail",
    getSenderIdentities({ userId }: { userId?: string }): GmailSendAsAlias[] {
      const { aliases } = getStoredGmailSendAsAddresses(userId);
      return aliases.map((a) =>
        a.displayName ? { email: a.email, displayName: a.displayName } : { email: a.email },
      );
    },
  },
};

export async function clearStoredGmailSendAsAddresses() {
  writeSettings({});
}

export async function clearStoredUserGmailSendAsAddresses(userId: string) {
  writeSettings({}, userId);
}

/**
 * Reads the sender addresses from Gmail and keeps those it can send from: for this person, or without one
 * for the shared account. An answer that names none keeps the stored ones, for every account has at least
 * its primary address.
 */
async function refreshSendAsAddresses(userId?: string) {
  const aliases = (await readGmailSendAs(userId)).filter(canSendAs);
  const addresses = normalizeSendAsAddresses(aliases);
  if (addresses.length === 0) throw new Error("Gmail did not return a sender address of the mailbox.");
  const normalizedAliases = normalizeSendAsAliases(aliases);
  writeSettings(
    {
      sendAsAddresses: addresses,
      sendAsAliases: normalizedAliases,
      sendAsSyncedAt: new Date().toISOString(),
    },
    userId,
  );
  return normalizedAliases;
}

export async function refreshGmailSendAsAddresses() {
  return refreshSendAsAddresses();
}

export async function refreshUserGmailSendAsAddresses(userId: string) {
  return refreshSendAsAddresses(userId);
}

// Connector-level dev-mode redirect chokepoint.
// Reads the email-system-development connector config (same key written by
// src/lib/email-system.ts saveEmailSystemDevelopmentSettings) and rewrites
// to/cc/bcc to the override recipient when developmentModeEnabled is true.
// Applied INSIDE sendGmailMessage so every caller path — direct, through the
// email provider, or via sendEmailThroughSystem — gets the same protection.
function applyDevelopmentRecipientOverride(message: EmailSystemMessage): EmailSystemMessage {
  const deps = getGmailDeps();
  const settings = deps.readConnectorConfigFromDatabase<{
    developmentModeEnabled?: boolean;
    overrideRecipientEmail?: string;
  }>("email-system-development", {});
  if (settings.developmentModeEnabled !== true) return message;
  const override = String(settings.overrideRecipientEmail ?? "").trim();
  if (!override) {
    throw new Error("Development mode is enabled, but no override recipient email is configured.");
  }
  return { ...message, to: [override], cc: [], bcc: [] };
}

/** The send request for one mail. Nothing has been sent while this runs. */
async function prepareGmailSend(rawMessage: EmailSystemMessage, options?: { userId?: string }) {
  const message = applyDevelopmentRecipientOverride(rawMessage);
  await getGmailDeps().oauth.refreshAccessTokenIfNeeded(options?.userId ? { userId: options.userId, connectorKey: "gmail" } : undefined);
  const fromEmail = await resolveGmailFromEmail(message.fromEmail, options?.userId);
  if (!fromEmail) {
    throw new Error("No Gmail sender account is connected.");
  }

  const lines = [
    `From: ${formatMailboxHeader(message.fromName, fromEmail)}`,
    `To: ${message.to.map((recipient) => sanitizeHeaderValue(recipient)).join(", ")}`,
    ...(message.cc?.length ? [`Cc: ${message.cc.map((recipient) => sanitizeHeaderValue(recipient)).join(", ")}`] : []),
    ...(message.bcc?.length ? [`Bcc: ${message.bcc.map((recipient) => sanitizeHeaderValue(recipient)).join(", ")}`] : []),
    ...(message.replyTo ? [`Reply-To: ${sanitizeHeaderValue(message.replyTo)}`] : []),
    `Subject: ${encodeMimeHeader(message.subject)}`,
    ...(message.inReplyTo ? [`In-Reply-To: ${sanitizeHeaderValue(message.inReplyTo)}`] : []),
    ...(message.references?.length ? [`References: ${message.references.map((value) => sanitizeHeaderValue(value)).join(" ")}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    message.textBody,
  ];

  return {
    pathname: "/messages/send",
    method: "POST",
    body: {
      raw: base64UrlEncode(lines.join("\r\n")),
      ...(message.providerThreadId ? { threadId: message.providerThreadId } : {}),
    },
    userId: options?.userId,
  };
}

/**
 * Sends one mail. Once Gmail accepted it, the mail has left and is reported as
 * sent, with what is known of it: `internetMessageId` is absent when it could
 * not be read, and `providerMessageId` is blank when Gmail named none. A
 * failure with the code `tool_error` says that nothing was sent; any other one
 * leaves open whether the mail is out.
 */
export async function sendGmailMessage(rawMessage: EmailSystemMessage, options?: { userId?: string }): Promise<EmailSendReceipt> {
  const request = await beforeSend(() => prepareGmailSend(rawMessage, options));

  let accepted: { id?: unknown; threadId?: unknown } | null;
  try {
    accepted = await gmailFetch<{ id?: unknown; threadId?: unknown } | null>(request);
  } catch (error) {
    throw sendRequestError(error);
  }

  const sentAt = new Date().toISOString();
  const { id, threadId } = accepted ?? {};
  const providerMessageId = typeof id === "string" && id.trim() ? id : "";
  const internetMessageId = providerMessageId ? await readSentMessageId(providerMessageId, options?.userId) : undefined;
  return {
    providerId: "gmail",
    providerMessageId,
    ...(typeof threadId === "string" && threadId.trim() ? { providerThreadId: threadId } : {}),
    ...(internetMessageId ? { internetMessageId } : {}),
    sentAt,
  };
}

/** Pages of ten candidates a search of the whole mailbox reads before it gives up. */
const MAX_REPLY_SEARCH_PAGES = 10;

export async function findGmailReplyInThread(input: {
  providerThreadId?: string;
  recipientEmail: string;
  sentAfter?: string;
  userId?: string;
}): Promise<EmailReplyMatch | null> {
  const oauthSettings = await getGmailDeps().oauth.refreshAccessTokenIfNeeded(
    input.userId ? { userId: input.userId, connectorKey: "gmail" } : undefined,
  );
  const senderEmail = parseEmailAddress(oauthSettings.accountEmail);
  const recipientEmail = parseEmailAddress(input.recipientEmail);
  const sentAfterTime = input.sentAfter ? new Date(input.sentAfter).getTime() : 0;
  if (input.providerThreadId) {
    const payload = await gmailFetch<{
      messages?: Array<{
        id?: string;
        threadId?: string;
        internalDate?: string;
      }>;
    }>({
      pathname: `/threads/${encodeURIComponent(input.providerThreadId)}?format=minimal`,
      userId: input.userId,
    });

    for (const message of payload.messages ?? []) {
      const internalDate = Number(message.internalDate ?? 0);
      if (!message.id || internalDate < sentAfterTime) {
        continue;
      }
      const metadata = await getMessageMetadata(message.id, input.userId);
      const fromHeader = metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "from")?.value;
      const subjectHeader = metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "subject")?.value;
      const fromEmail = parseEmailAddress(fromHeader);
      if (!fromEmail || fromEmail === senderEmail || fromEmail !== recipientEmail) {
        continue;
      }
      return {
        providerId: "gmail",
        providerMessageId: metadata.id ?? message.id,
        providerThreadId: metadata.threadId ?? message.threadId ?? input.providerThreadId,
        internetMessageId:
          metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "message-id")?.value,
        subject: subjectHeader ?? "(no subject)",
        fromEmail,
        snippet: metadata.snippet,
        receivedAt: internalDate ? new Date(internalDate).toISOString() : new Date().toISOString(),
      };
    }
  }

  // Without a conversation id the whole mailbox is searched, whichever of its
  // addresses the mail went to: an answer goes to the address that sent, which
  // can be a send-as address, and an answer the person has binned is still an
  // answer (cinatra#6836). With one, the search stays with mail to the main
  // address: a mail elsewhere is not taken for a reply in that conversation.
  const wholeMailbox = !input.providerThreadId;
  const queryParts = [`from:${recipientEmail}`];
  if (!wholeMailbox && senderEmail) {
    queryParts.push(`to:${senderEmail}`);
  }
  if (input.sentAfter) {
    queryParts.push(`after:${Math.floor(new Date(input.sentAfter).getTime() / 1000)}`);
  }
  const search = `/messages?q=${encodeURIComponent(queryParts.join(" "))}&maxResults=10${wholeMailbox ? "&includeSpamTrash=true" : ""}`;

  let pageToken: string | undefined;
  for (let page = 0; page < MAX_REPLY_SEARCH_PAGES; page += 1) {
    const payload = await gmailFetch<{
      messages?: Array<{ id?: string; threadId?: string }>;
      nextPageToken?: string;
    }>({
      pathname: pageToken ? `${search}&pageToken=${encodeURIComponent(pageToken)}` : search,
      userId: input.userId,
    });

    for (const message of payload.messages ?? []) {
      if (!message.id) {
        continue;
      }
      const metadata = await getMessageMetadata(message.id, input.userId);
      const fromHeader = metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "from")?.value;
      const subjectHeader = metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "subject")?.value;
      const fromEmail = parseEmailAddress(fromHeader);
      if (!fromEmail || fromEmail === senderEmail || fromEmail !== recipientEmail) {
        continue;
      }
      const internalDate = Number(metadata.internalDate ?? 0);
      if (internalDate && internalDate < sentAfterTime) {
        continue;
      }
      return {
        providerId: "gmail",
        providerMessageId: metadata.id ?? message.id,
        providerThreadId: metadata.threadId ?? message.threadId,
        internetMessageId:
          metadata.payload?.headers?.find((header) => String(header.name ?? "").toLowerCase() === "message-id")?.value,
        subject: subjectHeader ?? "(no subject)",
        fromEmail,
        snippet: metadata.snippet,
        receivedAt: internalDate ? new Date(internalDate).toISOString() : new Date().toISOString(),
      };
    }

    pageToken = payload.nextPageToken;
    if (!wholeMailbox || !pageToken) {
      return null;
    }
  }

  throw new Error("Gmail found more mails than the reply search reads, so it cannot tell whether there is a reply.");
}

// DI host-coupling escape.
// Host wires concrete impls of database/nango at boot via
// `registerGmailConnector(...)` from `src/lib/register-transport-connectors.ts`.
export { registerGmailConnector } from "./deps";
export type { GmailConnectorDeps } from "./deps";

// EmailConnector singleton conforming to the provider-neutral contract from
// `@cinatra-ai/email-connector`. Host registers this via
// registerEmailConnector(gmailEmailConnector) at boot.
export { gmailEmailConnector } from "./email-connector";
