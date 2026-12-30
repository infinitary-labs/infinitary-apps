import type { DshToolServerAddress } from "./dshToolServer";

/**
 * The generated DSH profile patch for one Infinitary session (`--patch`): a
 * YAML entry list overlaid on the `sdk` profile, applied after its bundles
 * and its own `cordis.patch.yml`. A patch entry replaces a field whole
 * (`applyPatches`), so each config below is written complete.
 *
 * What the patch sets:
 * - `system-prompt`: the session's own prompt text as the persona prefix,
 *   with the harness's identity and runtime context lines off. The app's
 *   roles build the whole prompt (base + the captain's served text), and
 *   DSH's own lines would name another harness inside an Infinitary crew.
 *   DSH interpolates `{{variable}}` strictly in persona text, so any `{{`
 *   in the prompt is written `{ {`: it can never throw at render.
 * - `mcp-manager`: the session's `infinitary` tool server (loopback, bearer
 *   key in this file only) serving the app's bound tools as
 *   `mcp__infinitary__<name>`.
 * - The harness's own host-plane tools, off: an Infinitary session's surface
 *   is its spec's tools. With `builtins: "coding"` the app serves its own
 *   gated coding tools through the same server (`dshCodingTools`), so the
 *   action gate, the person's hooks and the edit notifications apply as they
 *   do on every other runtime; DSH's own tools have no such gate.
 */

/**
 * The DSH host-plane rows turned off in every Infinitary session: DSH's own
 * coding, file, web, goal, subagent, schedule, UI and plugin tools, its
 * instruction and skill loaders, and the workspace/office helpers.
 */
// i18n-exempt: DSH row ids, never shown to a person
export const DSH_DISABLED_ROWS = [
  "tool-plugin-manager",
  "tool-bash",
  "tool-pwsh",
  "tool-jobs",
  "tool-fs",
  "tool-fs-search",
  "agent-instructions",
  "skill-filesystem",
  "tool-skill",
  "command-goal",
  "tool-goal",
  "plan-mode",
  "subagent",
  "agent-team",
  "tool-agent-team",
  "tool-subagent-control",
  "tool-subagent",
  "tool-subagent-fork",
  "workflow-ptc",
  "tool-workflow",
  "tool-todo",
  "tool-web",
  "web-search-deepseek",
  "web-deepseek-api",
  "web-fetch-http",
  "time-context",
  "tool-schedule",
  "tool-ask-user",
  "present",
  "tool-document",
  "tool-cordis",
  "cordis-host-runner",
  "schedule",
  "office-kit",
  "skill-office",
  "workspace-dependencies",
  "workspace",
  "connection",
  "file-upload",
  "action-cards",
  "creation-recommendations",
  "plugin-recommendations",
  "deliverable-file-references",
  "file-reference-local",
  "commands",
] as const;

/**
 * The prompt text DSH renders: its strict `{{variable}}` interpolation is
 * defused by writing `{{` as `{ {`; the text is otherwise the app's own.
 */
export function dshPromptText(text: string): string {
  return text.replace(/\{\{/g, "{ {");
}

/** A YAML double-quoted scalar (JSON is a subset of YAML). */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

/** What the patch is generated for. */
export type DshPatchInput = {
  /** The session's whole prompt: the role's base and the captain's served text. */
  prompt: string;
  /** The session's tool server, when it has one. */
  server?: DshToolServerAddress;
  /** The rows to turn off: the defaults, or none for a session that keeps DSH's own. */
  disabledRows?: readonly string[];
  /** Extra `mcp-manager` servers, by name, already as YAML lines (rarely needed). */
  extra?: readonly string[];
};

/** The generated patch file's whole text. */
export function dshPatchText(input: DshPatchInput): string {
  // i18n-exempt: generated DSH profile patch YAML, never shown to a person
  const header = ["# Generated for one Infinitary session; do not edit."];
  // i18n-exempt: generated DSH profile patch YAML, never shown to a person
  const prompt = [
    "- id: system-prompt",
    "  config:",
    "    includeHarnessIdentity: false",
    "    includeRuntimeContext: false",
    `    personaPrefix: ${yamlString(dshPromptText(input.prompt))}`,
  ];
  const server: string[] = [];
  if (input.server) {
    const headers = Object.fromEntries(
      input.server.headers.map((header) => [header.name, header.value]),
    );
    // i18n-exempt: generated DSH profile patch YAML, never shown to a person
    server.push(
      "- id: mcp-manager",
      "  config:",
      "    servers:",
      `      ${input.server.name}:`,
      "        transport: streamable-http",
      `        url: ${yamlString(input.server.url)}`,
      "        headers:",
    );
    for (const [name, value] of Object.entries(headers))
      server.push(`          ${name}: ${yamlString(value)}`);
    // i18n-exempt: generated DSH profile patch YAML, never shown to a person
    server.push(
      "        enabled: true",
      "        toolLoading: eager",
      "        failOnStartupError: true",
    );
  }
  const disabled = (input.disabledRows ?? DSH_DISABLED_ROWS).flatMap((row) => [
    `- id: ${row}`,
    // i18n-exempt: generated DSH profile patch YAML, never shown to a person
    "  disabled: true",
  ]);
  return [...header, ...prompt, ...server, ...disabled, ...(input.extra ?? [])].join("\n") + "\n";
}
