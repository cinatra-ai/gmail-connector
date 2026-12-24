/**
 * Security proof: refreshGmailSendAsAddressesAction calls
 * requireExtensionAction(GMAIL_PACKAGE_ID, "read") as its FIRST executable
 * statement. A server action is reachable by anyone who can POST to the page, so
 * the authorization has to be IN the function. "read" admits any workspace
 * member, and the action scopes itself to the session user: this self-service
 * mutation must NOT require admin.
 *
 * Where it runs: this repository's own CI skips its tests (it declares host
 * packages as optional peers), and the host's extension suites run them at the
 * commit the host pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function sliceBalancedBlock(source: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(openBraceIndex + 1, i);
    }
  }
  throw new Error("unbalanced block");
}

function extractFunctionBody(source: string, fnName: string): string {
  const marker = `export async function ${fnName}`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`fn ${fnName} not found`);
  return sliceBalancedBlock(source, source.indexOf("{", start));
}

function firstExecutableStatement(body: string): string {
  let s = body;
  for (;;) {
    const before = s;
    s = s.replace(/^\s+/, "");
    if (s.startsWith("//")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1);
    } else if (s.startsWith("/*")) {
      const end = s.indexOf("*/");
      s = end === -1 ? "" : s.slice(end + 2);
    }
    if (s === before) break;
  }
  return s;
}

const SOURCE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "actions.ts"),
  "utf-8",
);

describe("gmail server action — extension read (workspace) gate", () => {
  it("refreshGmailSendAsAddressesAction: the FIRST executable statement is the requireExtensionAction read gate", () => {
    const body = extractFunctionBody(SOURCE, "refreshGmailSendAsAddressesAction");
    expect(
      firstExecutableStatement(body).startsWith(
        `await requireExtensionAction(GMAIL_PACKAGE_ID, "read");`,
      ),
    ).toBe(true);
  });
});
