import { CLAUDE_CLIENT_MISSING_TEXT } from "@shared/claudeClient";
import type { AccountBinding } from "../accounts/accountBackend";
import { accessFlagSettings, readClaudeAccess } from "../claude/claudeAccess";
import { claudeClientVersion, resolveClaudeExecutable } from "../claude/claudeCli";
import { IdleClaudeQueryStopped } from "../claude/claudeIdleQuery";
import { type ReadLocalClaudeSetup, readLocalClaudeSetup } from "../claude/claudeLocalSetup";
import {
  type ClaudeModelRow,
  claudeCatalogIsBuiltInPicker,
  claudeCatalogIsOutdated,
  claudeServedModels,
  readClaudeModelCatalog,
} from "../claude/claudeModelCatalog";
import { tryClientLease } from "../claude/claudeStoreLease";
import type { CatalogAccount, CatalogReader } from "./servedModels";

/**
 * The runtime read for the one subscription served by its own client
 * (docs/model-lists.md). It asks the client the account runs under - the
 * only authority on what that subscription serves on this machine - and
 * reports a failure as a failure, never as an empty catalog.
 *
 * Claude: the installed client's own account-aware catalog
 * (`supportedModels()`), read in the account's own folder - never another
 * login's, which may serve another plan's models. It runs beside the first
 * mate's and crewmates' clients on that folder as one more client
 * (`tryClientLease`), and defers only while a sign-in, sign-out or renewal
 * rewrites the store; a sign-in or sign-out that starts during the read ends
 * it, which defers it too. A deferred read keeps what is in hand and starts
 * again at the next allowance reading (`ServedModels.retryDeferred`).
 */
export function claudeListReader(options: {
  configDir: (account: CatalogAccount) => string;
  bindingOf?: (account: CatalogAccount) => AccountBinding;
  /** Settles once its client has exited, and ends early when `stop` aborts. */
  read?: (configDir: string, stop: AbortSignal, executable?: string) => Promise<ClaudeModelRow[]>;
  /** How the local command signs in; tests hand in their own. */
  localSetup?: ReadLocalClaudeSetup;
  clientVersion?: (executable?: string) => Promise<string | undefined>;
}): CatalogReader {
  const read =
    options.read ??
    (async (configDir: string, stop: AbortSignal, executable?: string) => {
      const local = executable
        ? await (options.localSetup ?? readLocalClaudeSetup)({ executable, configDir, stop })
        : undefined;
      return readClaudeModelCatalog({
        configDir,
        utilityQos: true,
        ...(local
          ? { executable, settings: local.access, env: local.env }
          : { settings: accessFlagSettings(await readClaudeAccess()) }),
        stop,
      });
    });
  const version =
    options.clientVersion ??
    (async (executable = resolveClaudeExecutable()) => {
      return executable ? claudeClientVersion(executable) : undefined;
    });
  return async (account) => {
    const binding = options.bindingOf?.(account);
    const executable = binding?.via === "local-claude" ? binding.executable : undefined;
    if (binding?.via === "local-claude" && !executable) {
      return { status: "failed", reason: "no_client" };
    }
    const configDir =
      binding?.via === "own-folder" ? binding.configDir : options.configDir(account);
    const lease = tryClientLease(configDir);
    if (!lease) return { status: "deferred" };
    let outcome:
      | { ok: true; rows: ClaudeModelRow[]; version?: string }
      | { ok: false; error: string };
    try {
      outcome = {
        ok: true,
        rows: await read(configDir, lease.stop, executable),
        version: await version(executable),
      };
    } catch (caught) {
      if (caught instanceof IdleClaudeQueryStopped || lease.stop.aborted)
        return { status: "deferred" };
      outcome = { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
    } finally {
      lease.release();
    }
    if (!outcome.ok) {
      if (outcome.error === CLAUDE_CLIENT_MISSING_TEXT)
        return { status: "failed", reason: "no_client" };
      if (/in time/i.test(outcome.error)) return { status: "failed", reason: "timeout" };
      return {
        status: "failed",
        reason: "error",
        ...(executable ? {} : { detail: outcome.error }),
      };
    }
    if (claudeCatalogIsOutdated(outcome.rows, outcome.version)) {
      return {
        status: "failed",
        reason: "unrecognised",
        detail: "client catalog predates Haiku 5.5",
      };
    }
    if (claudeCatalogIsBuiltInPicker(outcome.rows)) {
      return {
        status: "failed",
        reason: "unrecognised",
        detail: "client answered with aliases only, the shape of its built-in picker",
      };
    }
    return {
      status: "ok",
      models: claudeServedModels(outcome.rows),
      ...(outcome.version ? { clientVersion: outcome.version } : {}),
    };
  };
}
