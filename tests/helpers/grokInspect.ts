import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A real `grok inspect --json` report from the installed Grok Build 2.0.15
 * (`tests/fixtures/grok/<name>.json`), its folders moved to a test's own:
 * `/Users/person/project` to `cwd`, and the rest of `/Users/person` to
 * `personHome`. `inspect-isolated` loads nothing of the person's;
 * `inspect-outside` loads an instruction file from Claude's folder, a skill
 * from the person's own skills and an MCP server from Claude's settings.
 *
 * The report is parsed before its paths are moved, so a folder's own
 * characters, such as a Windows backslash, never pass through JSON's escapes.
 */
export function grokInspectReport(
  name: "inspect-isolated" | "inspect-outside",
  folders: { cwd: string; personHome: string },
): Record<string, unknown> {
  const report = JSON.parse(
    readFileSync(join(import.meta.dirname, "../fixtures/grok", `${name}.json`), "utf8"),
  ) as Record<string, unknown>;
  return moved(report, folders) as Record<string, unknown>;
}

const PROJECT = "/Users/person/project";
const PERSON = "/Users/person";

function moved(value: unknown, folders: { cwd: string; personHome: string }): unknown {
  if (typeof value === "string") {
    if (value === PROJECT || value.startsWith(`${PROJECT}/`)) {
      return join(folders.cwd, ...value.slice(PROJECT.length).split("/").filter(Boolean));
    }
    if (value === PERSON || value.startsWith(`${PERSON}/`)) {
      return join(folders.personHome, ...value.slice(PERSON.length).split("/").filter(Boolean));
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => moved(item, folders));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, moved(item, folders)]),
    );
  }
  return value;
}
