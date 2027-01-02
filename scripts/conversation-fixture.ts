import { sep } from "node:path";

/**
 * A conversation reading as the phone's fixture writes it: the run's temporary
 * folder becomes `/kept`, the pasted files it holds get stable names and card
 * and offer ids get stable stand-ins, the same wherever each recurs.
 *
 * On Windows the folder's path appears in the JSON text with its backslashes
 * escaped, so both the raw and the JSON spelling are matched; the rest of each
 * kept path keeps those separators, which are written as `/` so the fixture
 * reads the same on every computer.
 */
export function stableConversationFixture(reading: unknown, kept: string): string {
  const keptPosix = kept.split(sep).join("/");
  const forms = new Set([
    kept,
    keptPosix,
    JSON.stringify(kept).slice(1, -1),
    JSON.stringify(keptPosix).slice(1, -1),
  ]);
  let text = `${JSON.stringify(reading, null, 2)}\n`;
  for (const form of forms) if (form) text = text.replaceAll(form, "/kept");
  // What follows the folder in a kept path is still JSON-escaped backslashes on Windows.
  text = text.replace(/\/kept(?:\\\\[^"\\]*)*/g, (path) => path.replaceAll("\\\\", "/"));
  const stable = new Map<string, string>();
  const files = new Map<string, string>();
  return text
    .replace(/(\/kept\/overflow\/[a-z-]+-)([0-9a-f]{8})\.txt/g, (_, name, id) => {
      if (!files.has(id)) files.set(id, String(files.size + 1).padStart(8, "0"));
      return `${name}${files.get(id)}.txt`;
    })
    .replace(/card-fm-(\d+)-[0-9a-f]{6}\b/g, (_, n) => `card-fm-${n}`)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
      if (!stable.has(id)) stable.set(id, `00000000-0000-4000-8000-${String(stable.size + 1).padStart(12, "0")}`);
      return stable.get(id)!;
    });
}
