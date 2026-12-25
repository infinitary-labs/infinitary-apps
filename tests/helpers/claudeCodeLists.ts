import type { ClaudeModelRow } from "../../src/core/claude/claudeModelCatalog";

/**
 * Two real Claude Code model-list readings (INA-2's part say-why-update).
 * Each is the `models` of the initialize answer that Claude Code 2.1.352 and
 * 2.1.358 gave on 2026-12-25 - the answer `Query.supportedModels()` returns -
 * from the vendor's own darwin-arm64 build (downloads.claude.ai, checksum
 * checked), run in an empty home with no sign-in, so it holds the client's
 * built-in picker: aliases only.
 */
const PICKER_2_1_352: ClaudeModelRow[] = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)" },
  { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus" },
  { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable" },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet" },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku" },
];

const PICKER_2_1_358: ClaudeModelRow[] = [
  { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)" },
  { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus" },
  { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable" },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet" },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku" },
];

/**
 * The rows a signed-in account's list adds to the picker: the models by
 * their own ids, as the signed-in reading of Claude Code 2.1.356 on
 * 2026-12-22 gave them (`RELISTED_ROWS` in claudeModelCatalog.test.ts). A
 * signed-in read cannot be recorded in a test, so both readings above carry
 * these rows; none of them is a 5.6 model.
 */
const SIGNED_IN_ROWS: ClaudeModelRow[] = [
  { value: "claude-opus-5-5", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5" },
  { value: "claude-sonnet-5-5", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5" },
  { value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1" },
  { value: "claude-opus-4-8", resolvedModel: "claude-opus-4-8", displayName: "Opus 4.8" },
];

/** What a signed-in account read through Claude Code 2.1.352 lists: no 5.6 model. */
export const CLAUDE_CODE_2_1_352_LIST: ClaudeModelRow[] = [...PICKER_2_1_352, ...SIGNED_IN_ROWS];

/** What a signed-in account read through Claude Code 2.1.358 lists: both 5.6 models. */
export const CLAUDE_CODE_2_1_358_LIST: ClaudeModelRow[] = [...PICKER_2_1_358, ...SIGNED_IN_ROWS];
