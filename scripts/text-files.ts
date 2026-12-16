import { readFileSync } from "node:fs";

/** A repository text file's content, independent of the checkout's line endings. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Read checked-out text with the same logical content on LF and CRLF checkouts. */
export function readTextFile(path: string): string {
  return normalizeLineEndings(readFileSync(path, "utf8"));
}

/** Whether a checked-out text file matches generated text, ignoring only line endings. */
export function textFileMatches(path: string, expected: string): boolean {
  try {
    return readTextFile(path) === normalizeLineEndings(expected);
  } catch {
    return false;
  }
}

/** Whether a generated file matches; binary outputs remain byte-exact. */
export function generatedFileMatches(path: string, expected: string | Buffer): boolean {
  if (typeof expected === "string") return textFileMatches(path, expected);
  try {
    return readFileSync(path).equals(expected);
  } catch {
    return false;
  }
}
