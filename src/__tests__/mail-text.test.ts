import { describe, expect, it } from "vitest";

import { base64UrlEncode, parseEmailAddress } from "../mail-text";

// Both functions replaced a regular expression that is slow on some texts. The
// earlier forms stand here, and the results have to stay the same.

function earlierAddress(value: string | null | undefined) {
  const normalized = String(value ?? "").trim();
  const match = normalized.match(/<([^>]+)>/);
  return (match?.[1] ?? normalized).trim().toLowerCase();
}

function earlierEncoding(value: string) {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** Every text of up to `length` characters of the alphabet. */
function textsOf(alphabet: string[], length: number): string[] {
  let longest = [""];
  const all = [""];
  for (let i = 0; i < length; i += 1) {
    longest = longest.flatMap((text) => alphabet.map((character) => text + character));
    all.push(...longest);
  }
  return all;
}

describe("parseEmailAddress", () => {
  it.each<string | null | undefined>([
    "ada@example.com",
    "  Ada@Example.COM ",
    "Ada Lovelace <ada@example.com>",
    "\"Lovelace, Ada\" < Ada@Example.com >",
    "Ada <ada@example.com>, Bob <bob@example.com>",
    "<> <ada@example.com>",
    "<<ada@example.com>>",
    "a <b <ada@example.com>",
    "ada@example.com>",
    "<ada@example.com",
    "<first\nsecond>",
    "<".repeat(2000),
    `${"<=".repeat(1000)}>`,
    "<>".repeat(1000),
    "",
    null,
    undefined,
  ])("gives the earlier result for %j", (value) => {
    expect(parseEmailAddress(value)).toBe(earlierAddress(value));
  });

  it("gives the earlier result for every short text of the characters that matter", () => {
    const differing = textsOf(["<", ">", "a", "B", " ", "\n"], 6).filter(
      (text) => parseEmailAddress(text) !== earlierAddress(text),
    );
    expect(differing).toEqual([]);
  });
});

describe("base64UrlEncode", () => {
  it.each([
    "",
    "a",
    "ab",
    "abc",
    "From: Ada <ada@example.com>\r\nSubject: =?UTF-8?B?w6Q=?=\r\n\r\nBody",
    "\u00fb\u00ff\u00fe?>~",
    "\u{1F600} \u4e2d",
    "lone \ud800 surrogate",
    "=".repeat(2000) + "a",
  ])("gives the earlier result for %j", (value) => {
    expect(base64UrlEncode(value)).toBe(earlierEncoding(value));
  });

  it("gives the earlier result for every character up to U+07FF at every padding length", () => {
    const differing = Array.from({ length: 0x800 }, (_, code) => String.fromCharCode(code))
      .flatMap((character) => [character, character.repeat(2), character.repeat(3), `a${character}`])
      .filter((text) => base64UrlEncode(text) !== earlierEncoding(text));
    expect(differing).toEqual([]);
  });
});
