import { askedFromAView } from "../../askedFromAView";
import { readLocalClaudeStatus } from "../../claude/claudeAuth";
import type { RunClaude } from "../../claude/claudeCli";
import { type ReadLocalClaudeSetup, readLocalClaudeSetup } from "../../claude/claudeLocalSetup";
import { tryExclusiveStoreTask } from "../../claude/claudeStoreLease";
import { askClaudeUsage } from "../../claude/claudeUsageRead";
import { hostPlatform } from "../../platform";
import { CREDENTIAL_UNAVAILABLE, LOCAL_CLAUDE_UNMETERED, type ProviderOutcome } from "../outcome";
import { parseClaudeUsage } from "./claude";

export function usesClientMeter(atHome?: () => boolean, platform = hostPlatform()): boolean {
  return platform === "darwin" && (askedFromAView() || !atHome?.());
}

export const localClaudeUnmetered: ProviderOutcome = {
  status: "not_measured",
  windows: [],
  reason: LOCAL_CLAUDE_UNMETERED,
};

/** The client's idle read can renew a login. Never race a turn or a sign-in, or fall back to asking macOS. */
export async function readClientAllowance(
  dir: string,
  now: number,
  ask = askClaudeUsage,
  local?: {
    executable: string;
    unmetered?: true;
    run?: RunClaude;
    readSetup?: ReadLocalClaudeSetup;
  },
): Promise<ProviderOutcome> {
  const read = await tryExclusiveStoreTask(dir, async () => {
    const options = { configDir: dir, utilityQos: true };
    if (!local) return ask(options);
    // The wrapper can change accounts between reads. Check again under the same lease.
    const { executable, run, readSetup = readLocalClaudeSetup } = local;
    const setup = await readSetup({ executable, configDir: dir }).catch(() => undefined);
    if (!setup) return undefined;
    const status = await readLocalClaudeStatus(dir, executable, run, async () => setup);
    if (status.state !== "signed-in" || !status.personalSubscription) return undefined;
    return ask({ ...options, executable, settings: setup.access, env: setup.env });
  }).catch(() => null);
  // A model list or session may already hold the store when the first meter starts.
  if (read && !read.ran && local?.unmetered) return localClaudeUnmetered;
  if (!read?.ran) return CREDENTIAL_UNAVAILABLE;
  if (!read.value) return localClaudeUnmetered;
  if (!read.value.limits) return CREDENTIAL_UNAVAILABLE;
  const usage = parseClaudeUsage(read.value.limits, now);
  if (!usage.windows.length) return CREDENTIAL_UNAVAILABLE;
  return { status: "ok", ...usage, ...(read.value.plan ? { plan: read.value.plan } : {}) };
}
