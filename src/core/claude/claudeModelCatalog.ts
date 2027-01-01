import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { compareVersions as compareModelVersions, modelLine } from "@shared/modelListing";
import type { ClaudeAccessSettings } from "./claudeAccess";
import { compareVersions } from "./claudeCli";
import { type IdleClaudeQueryFactory, withIdleClaudeQuery } from "./claudeIdleQuery";
import { CLAUDE_MODELS } from "./claudeModels";
import type { ClaudePersonEnv } from "./claudePersonEnv";

/**
 * Reading Claude's own catalog: the client's account-aware list
 * (`Query.supportedModels()`), for the subscription signed in where it runs -
 * a picker catalog, not exhaustive runnable-id proof on older clients.
 *
 * Two callers. The running app reads it in the background, under the store
 * lease, as the Claude account's runtime catalog read (docs/model-lists.md,
 * `src/core/models/clientLists.ts`); a failed read falls back to
 * CLAUDE_MODELS silently. And the live catalog check
 * (`claudeModelProbe.test.ts`, docs/claude-model-probe.md) holds
 * CLAUDE_MODELS and the starter map to the shared contract in
 * `src/core/models/catalogChecks.ts`: a dead or stale default fails, a
 * family's newest generation missing from the list fails, and older
 * generations the client re-lists are digest only.
 *
 * Reading the catalog costs nothing: it is one idle session of the client
 * (`claudeIdleQuery.ts`), closed as soon as the list is in hand.
 */

/** The part of the client's `ModelInfo` this guard reads. */
export type ClaudeModelRow = {
  /** The id to pass as `model`; may be an alias ("sonnet", "opus[1m]"). */
  value: string;
  /** The canonical wire id that alias resolves to, when the client says. */
  resolvedModel?: string;
  /** The client's own label ("Opus 4.8"; "Default (recommended)" for the alias). */
  displayName?: string;
};

export type ClaudeCatalogQuery = Pick<Query, "supportedModels" | "close">;

export type ClaudeCatalogQueryFactory = IdleClaudeQueryFactory<ClaudeCatalogQuery>;

/** Long enough for a cold start of a 300MB single-file client. */
export const CATALOG_TIMEOUT_MS = 90_000;

/**
 * A context-window variant marker: the client offers `claude-opus-5-5[1m]` for
 * the same model Infinitary routes to as `claude-opus-5-5`. It selects a window,
 * not a different model, so it is not drift.
 */
const CONTEXT_VARIANT = /\[[^\]]*\]$/;

/**
 * A dated snapshot: `claude-haiku-4-5-20251001` is today's build of the
 * family Infinitary names as `claude-haiku-4-5`. CLAUDE_MODELS deliberately
 * names families (the client resolves them to the current build), so a check
 * that demanded the date would fail on every point release - which is a
 * broken guard, not a caught drift.
 */
const DATED_SNAPSHOT = /-\d{8}$/;

/** A family and its version, as Anthropic names a model, rather than a gateway's own name. */
const ANTHROPIC_ID = /^claude-[a-z]+-\d+(?:-\d+)*$/;

/**
 * The Anthropic id behind a model name the client reports. With the person's
 * `modelOverrides` (`claudeAccess.ts`), clients 2.1.234 and 2.1.358 name the
 * gateway's model in what an alias resolves to, in the usage of a subagent
 * started on an alias, and in whatever name the gateway's reply carries; a
 * model asked for by its id keeps that id at the session's start and in
 * usage. Several ids may share one gateway name, or be another id's: the
 * model `asked` for is then the one meant, else the newest of the family an
 * `asked` alias names, else the newest, since the client's aliases name the
 * newest model of a family.
 */
export function anthropicModelId(
  name: string,
  overrides: Readonly<Record<string, string>> = {},
  asked?: string,
): string {
  const windowless = (text: string) => text.trim().replace(CONTEXT_VARIANT, "");
  const ids = Object.keys(overrides).filter(
    (id) => windowless(overrides[id] ?? "") === windowless(name),
  );
  const bare = canonicalClaudeModelId({ value: name });
  const wanted = canonicalClaudeModelId({ value: asked ?? "" });
  const own = ids.find((id) => canonicalClaudeModelId({ value: id }) === wanted);
  if (own) return own;
  // A gateway may name a model with an alias's word ("sonnet"), so only a full id is its own answer.
  if (bare === wanted && ANTHROPIC_ID.test(wanted)) return name;
  const meant = ids.length > 0 && ANTHROPIC_ID.test(bare) ? [name, ...ids] : ids;
  const version = (id: string) => modelLine(canonicalClaudeModelId({ value: id })).version;
  const family = meant.filter((id) => id.startsWith(`claude-${wanted}-`));
  return (
    (family.length > 0 ? family : meant).sort((a, b) =>
      compareModelVersions(version(b), version(a)),
    )[0] ?? name
  );
}

/**
 * What a row stands for, as `anthropicModelId` is asked for it. Client 2.1.358
 * can give the row of a mapped alias the gateway's name as its `value` too;
 * the family is then only in its label ("Sonnet").
 */
function rowAsks(row: ClaudeModelRow): string {
  const named = row.value === row.resolvedModel && !ANTHROPIC_ID.test(canonicalClaudeModelId(row));
  return (named && row.displayName?.trim().split(/\s/)[0]?.toLowerCase()) || row.value;
}

/**
 * One catalog row as the runnable model id Infinitary would name. The client's
 * own `resolvedModel` is the authority where it is given ("sonnet" ->
 * "claude-sonnet-5"); a row that does not resolve is taken at its `value`,
 * which is the id the client would accept for it either way.
 */
export function canonicalClaudeModelId(row: ClaudeModelRow): string {
  const wire = row.resolvedModel?.trim() || row.value.trim();
  return wire.replace(CONTEXT_VARIANT, "").replace(DATED_SNAPSHOT, "");
}

/**
 * The distinct models a catalog offers, in the order the client listed them.
 * Several rows collapse onto one model - "default", "opus[1m]" and a bare
 * "opus" are all Opus - so aliases are deduplicated rather than counted.
 */
export function canonicalClaudeModelIds(rows: readonly ClaudeModelRow[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const row of rows) {
    const id = canonicalClaudeModelId(row);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** First client with native Haiku 5.5 catalog metadata; not the session floor. */
export const CLAUDE_HAIKU_CATALOG_VERSION = "2.1.293";

/**
 * An older client's successful picker can omit a runnable Haiku 5.5.
 * Treat that known-incomplete read like any unavailable catalog, never add
 * a made-up account row. A current client's omissions remain authoritative.
 */
export function claudeCatalogIsOutdated(
  rows: readonly ClaudeModelRow[],
  version: string | undefined,
): boolean {
  return (
    version !== undefined &&
    compareVersions(version, CLAUDE_HAIKU_CATALOG_VERSION) < 0 &&
    !canonicalClaudeModelIds(rows).includes("claude-haiku-5-5")
  );
}

/**
 * Whether the answer has the shape of the client's built-in picker: rows
 * that are all aliases, none naming a model by its own id. Claude Code
 * answers a session from that picker when the account's own list is not
 * ready, and its aliases can point at an older model than the account
 * serves. Such an answer is treated like an unavailable read. It catches
 * only that shape: a built-in answer the client adds an explicit id to
 * passes, and is named by version below. An empty answer is its own
 * failure, not this one.
 */
export function claudeCatalogIsBuiltInPicker(rows: readonly ClaudeModelRow[]): boolean {
  return rows.length > 0 && !rows.some(namesItsOwnId);
}

/** Whether a row's `value` is the model id itself, not an alias for it. */
function namesItsOwnId(row: ClaudeModelRow): boolean {
  const own = canonicalClaudeModelId({ value: row.value });
  return own !== "" && own === canonicalClaudeModelId(row);
}

/**
 * An alias row's label names the alias ("Fable"), not the model it points
 * at today. Where it leaves out that model's version, the name comes from
 * the id, so `fable` on claude-fable-5-1 reads "Claude Fable 5.1".
 */
function aliasName(id: string, label: string): string | undefined {
  const { line, version } = modelLine(id);
  const number = version.join(".");
  if (!number || label.includes(number)) return undefined;
  const family = (line.split("|")[0] ?? "")
    .replace(/^claude-?/, "")
    .split("-")
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
  return family ? `Claude ${family} ${number}` : undefined;
}

/**
 * The catalog as Infinitary's runtime read keeps it (docs/model-lists.md): one
 * row per distinct model, named as CLAUDE_MODELS names it where it does,
 * else by the client's own label - an alias row's label with the model's
 * version added where the label leaves it out.
 */
export function claudeServedModels(
  rows: readonly ClaudeModelRow[],
): { id: string; name: string }[] {
  const shipped = new Map(CLAUDE_MODELS.map((model) => [model.id, model.name]));
  const byId = new Map<string, string>();
  for (const row of rows) {
    const id = canonicalClaudeModelId(row);
    if (!id) continue;
    const label = row.value.trim() === "default" ? undefined : row.displayName?.trim();
    const name =
      shipped.get(id) ??
      (label && !namesItsOwnId(row) ? aliasName(id, label) : undefined) ??
      (label ? (/^claude\b/i.test(label) ? label : `Claude ${label}`) : undefined);
    if (!byId.has(id) || (name && byId.get(id) === id)) byId.set(id, name ?? id);
  }
  return [...byId.entries()].map(([id, name]) => ({ id, name }));
}

/**
 * The models the connected subscription can actually run, as the client
 * itself reports them. Everything is released before this returns - the
 * session is closed on every path, including the timeout.
 */
export async function readClaudeModelCatalog(
  options: {
    cwd?: string;
    timeoutMs?: number;
    factory?: ClaudeCatalogQueryFactory;
    /** Run the client at utility QoS: the in-app read is background work. */
    utilityQos?: boolean;
    /** The account's own folder; absent, the machine's default login. */
    configDir?: string;
    /** The person's own settings a session is handed, as it is handed them (`claudeAccess.ts`). */
    settings?: ClaudeAccessSettings;
    /** Absent, the person's own settings file and shell are read (`claudeIdleQuery.ts`). */
    personEnv?: () => Promise<ClaudePersonEnv>;
    /** Ends the read early; the read then settles once its client has exited (`claudeIdleQuery.ts`). */
    stop?: AbortSignal;
  } = {},
): Promise<ClaudeModelRow[]> {
  return withIdleClaudeQuery(
    {
      ...options,
      timeoutMs: options.timeoutMs ?? CATALOG_TIMEOUT_MS,
      // i18n-exempt: a failed read falls back to the shipped list and is only logged.
      timeoutText: "Claude did not list its models in time.",
    },
    async (query) =>
      (await query.supportedModels()).map((row) =>
        row.resolvedModel
          ? {
              ...row,
              resolvedModel: anthropicModelId(
                row.resolvedModel,
                options.settings?.modelOverrides,
                rowAsks(row),
              ),
            }
          : row,
      ),
  );
}
