import { hostEnv } from "../hostEnv";
import { type ResolveClaudeSettings, resolveSettings } from "./claudeAccess";
import { readClaudePersonEnv, withClaudePersonEnv } from "./claudePersonEnv";

const ANTHROPIC_ADDRESS = "https://api.anthropic.com";

/**
 * Where a Claude client the app starts sends its requests, and the
 * environment whose proxy it takes: the organization's settings over the
 * person's, as the client lays them, and Anthropic's own address when neither
 * names one.
 */
export async function claudeAddress(
  resolve: ResolveClaudeSettings = resolveSettings,
): Promise<{ url: string; proxyEnv: NodeJS.ProcessEnv }> {
  // The shell gives privacy switches only, which an address does not turn on.
  const person = await readClaudePersonEnv(resolve, async () => undefined);
  const resolved = await resolve({ settingSources: ["user"] }).catch(() => undefined);
  const set: Record<"user" | "managed", Record<string, string>> = { user: {}, managed: {} };
  for (const { source, settings } of resolved?.sources ?? []) {
    if (source !== "user" && source !== "managed") continue;
    for (const [key, value] of Object.entries(settings?.env ?? {}))
      if (typeof value === "string") set[source][key] = value;
  }
  const url = (set.managed.ANTHROPIC_BASE_URL ?? set.user.ANTHROPIC_BASE_URL)?.trim();
  return {
    url: url && URL.canParse(url) ? url : ANTHROPIC_ADDRESS,
    proxyEnv: { ...withClaudePersonEnv(hostEnv(), person), ...set.managed },
  };
}
