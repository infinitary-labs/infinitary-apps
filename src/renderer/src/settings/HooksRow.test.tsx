import type { HookRow } from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HookEntry } from "./HooksRow";

/**
 * INF-23979's finding changed-program-words: a turned-on hook's note says
 * its copy keeps running only while it does, and says the hook stops its
 * calls once a program it runs changed or is gone (docs/hooks.md, "Kept
 * copies"), whether its source changed or went.
 */

const program = "C:\\Users\\sam\\AppData\\Local\\Programs\\Python\\Python313\\python.exe";
const hook = {
  id: "user-PreToolUse-0-0",
  source: "user" as const,
  origin: "C:\\Users\\sam\\.claude\\settings.json",
  event: "PreToolUse" as const,
  matcher: "Bash",
  type: "command",
  command: `"${program}" guard.py`,
  timeout: 60,
  files: [
    { path: program, sha256: "a".repeat(64), size: 105_832, exec: true, program: true as const },
  ],
  parts: [{ file: 0 }, " guard.py"],
  fingerprint: "f1",
};

function note({
  notRun,
  event = "PreToolUse",
  ...row
}: Pick<HookRow, "state" | "stopsCalls"> &
  Pick<HookRow["hook"], "notRun"> & { event?: "PreToolUse" | "UserPromptSubmit" }): string {
  const html = renderToStaticMarkup(
    <HookEntry
      row={{
        hook: { ...hook, event, ...(notRun ? { notRun } : {}) },
        approved: { ...hook, event, approvedAt: 1 },
        ...row,
      }}
      error={undefined}
      change={async () => true}
      written={false}
    />,
  );
  return html.slice(html.indexOf("data-hook-approved"));
}

it.each(["changed", "removed"] as const)("says what a %s hook does now", (state) => {
  const runs = note({ state });
  expect(runs).toContain("keeps running");
  expect(runs).not.toContain("stops every call");
  const stops = note({ state, stopsCalls: true });
  expect(stops).toContain("stops every call it covers");
  expect(stops).toContain(
    state === "changed" ? "until you turn it on again" : "until you turn it off",
  );
  expect(stops).not.toContain("keeps running");
});

it("names no Turn on again for a changed hook its row cannot turn on", () => {
  const stops = note({ state: "changed", stopsCalls: true, notRun: "matcher" });
  expect(stops).toContain("stops every call it covers until you turn it off");
  expect(stops).not.toContain("turn it on again");
});

// The review of issue #3579's change: a message hook's approved copy that
// cannot run says it adds nothing, never that it stops the calls it covers,
// since it covers none.
it("says a message hook whose program changed adds nothing until turned on again", () => {
  const words = note({ state: "changed", stopsCalls: true, event: "UserPromptSubmit" });
  // The markup escapes the note's apostrophe.
  expect(words).toContain(m.settingsHooksProgramChangedMessageNote().replaceAll("'", "&#x27;"));
  expect(words).not.toContain("stops every call");
});
