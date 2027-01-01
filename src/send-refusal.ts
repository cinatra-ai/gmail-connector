/**
 * A refusal means that nothing was sent. It keeps the HTTP status of the failed
 * call: the email connector answers "no email was sent" from that status.
 */
export class GmailSendRefusal extends Error {
  readonly code = "tool_error";
  override name = "GmailSendRefusal";
  readonly status: number | undefined;

  constructor(message: string, status: number | undefined) {
    super(message);
    this.status = status;
  }
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Runs what comes before the send request: every failure there is a refusal. */
export async function beforeSend<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new GmailSendRefusal(textOf(error), statusOf(error));
  }
}

// A client error says that Gmail did not take the mail, except for these: the
// request timed out, met a conflict, came too early or was throttled.
const UNCLEAR_CLIENT_ERRORS = [408, 409, 425, 429];

/** What a failed send request says about the mail. */
export function sendRequestError(error: unknown): Error {
  const status = statusOf(error);
  if (status !== undefined && status >= 400 && status < 500 && !UNCLEAR_CLIENT_ERRORS.includes(status)) {
    return new GmailSendRefusal(`Gmail refused the email (HTTP ${status}), so nothing was sent: ${textOf(error)}`, status);
  }
  return new Error(
    "Gmail did not confirm the send, so the email may be out. Check the Sent folder of the mailbox before you send it again.",
    { cause: error },
  );
}
