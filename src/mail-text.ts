/**
 * The address inside `<...>`, or the whole text, trimmed and in lower case. A
 * scan and not a regular expression, which is slow on many `<` without a `>`.
 */
export function parseEmailAddress(value: string | null | undefined) {
  const normalized = String(value ?? "").trim();
  return (bracketed(normalized) ?? normalized).trim().toLowerCase();
}

/** The first non-empty text from a `<` to the next `>`. */
function bracketed(text: string): string | undefined {
  for (let open = text.indexOf("<"); open !== -1; open = text.indexOf("<", open + 1)) {
    const close = text.indexOf(">", open + 1);
    if (close === -1) return undefined;
    if (close > open + 1) return text.slice(open + 1, close);
  }
  return undefined;
}

/** Base64 in the URL alphabet, without padding. */
export function base64UrlEncode(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}
