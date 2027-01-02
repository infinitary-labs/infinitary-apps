import {
  approvedHookSchema,
  type FoundHook,
  type HooksView,
  hookRowSchema,
  hooksViewSchema,
  writtenHookSchema,
} from "@shared/hooks";
import { expect, it } from "vitest";
import { z } from "zod";
import { messageHooksFor } from "./messageHooksCompatibility";

const found = (id: string, event: string, matcher: string, command: string): FoundHook => ({
  id,
  source: "user",
  origin: "/home/sam/.claude/settings.json",
  event,
  matcher,
  type: "command",
  command,
  timeout: 60,
  files: [
    {
      path: command,
      sha256: "a".repeat(64),
      size: 212,
      exec: true,
    },
  ],
  parts: [{ file: 0 }],
  fingerprint: `fp-${id}`,
});

const GUARD = found("user-guard", "PreToolUse", "Bash", "/home/sam/.claude/hooks/guard.sh");
const RECALL = found("user-recall", "UserPromptSubmit", "", "/home/sam/.claude/hooks/recall.sh");

const VIEW: HooksView = {
  enabled: true,
  rows: [
    { hook: GUARD, state: "on", approved: { ...GUARD, event: "PreToolUse", approvedAt: 1_000 } },
    {
      hook: RECALL,
      state: "on",
      approved: { ...RECALL, event: "UserPromptSubmit", approvedAt: 1_000 },
    },
  ],
  written: [
    { id: "w-lint", event: "PostToolUse", matcher: "Edit|Write", command: "pnpm exec biome check" },
    { id: "w-recall", event: "UserPromptSubmit", matcher: "", command: "/opt/recall/bin/recall" },
  ],
  organization: [],
};

// Issue #3579's approved plan and `message-hooks.md`: a view from before the
// change reads an approved or written hook's moment as a closed set, so one
// at `UserPromptSubmit` would leave the whole Hooks list unreadable there; it
// is answered the list less those hooks, on a read and on a change's answer,
// and a view naming the change, or another channel, is answered it whole.
it("answers the Hooks list to a view without message-hooks less its message hooks, and whole otherwise", () => {
  const olderEvent = z.enum(["PreToolUse", "PostToolUse"]);
  const olderView = hooksViewSchema.extend({
    rows: hookRowSchema
      .extend({ approved: approvedHookSchema.extend({ event: olderEvent }).optional() })
      .array(),
    written: writtenHookSchema.extend({ event: olderEvent }).array(),
  });
  const stripped = { ...VIEW, rows: [VIEW.rows[0]], written: [VIEW.written[0]] };
  for (const channel of ["inf:settings:hooks:get", "inf:settings:hooks:change"]) {
    expect(olderView.parse(messageHooksFor(channel, VIEW, []))).toEqual(stripped);
    expect(messageHooksFor(channel, VIEW, ["message-hooks"])).toBe(VIEW);
  }
  expect(messageHooksFor("inf:settings:hooks:file", VIEW, [])).toBe(VIEW);
});
