import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { takesBudget } from "@shared/budgetProviders";
import { isCustomApiProvider } from "@shared/customApi";
import type { PanelModelCatalog } from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { allowanceProviderOf } from "@shared/quota";
import type { AntigravityHome } from "../antigravity/antigravityHome";
import { ownAccountFacts } from "../computers/accountFacts";
import type { AccountVault } from "../pi/accountVault";
import type { PiAccountBackend } from "../pi/piAccountBackend";
import { panelAccountLabel } from "../quota/panelAccountLabels";
import { CATALOG_REFRESH_EVERY_MS } from "./accountStore";
import type { ServedModels } from "./servedModels";

/** The routing pool can fall back to a shipped list. Only an account's own read confirms access. */
export function panelModels(
  vault: Pick<AccountVault, "viewsNow" | "availableModelsByAccount" | "servesSync">,
  served: Pick<ServedModels, "read" | "reads" | "lastFailure">,
  antigravity: Pick<AntigravityHome, "offerRead">,
  pi: Pick<PiAccountBackend, "catalogCheck">,
  now = Date.now(),
): PanelModelCatalog[] {
  const { accounts, served: lists } = ownAccountFacts({
    rows: () => vault.viewsNow(),
    vault,
    allowance: () => null,
  });
  const claude = accounts.filter((a) => a.providerId === CLAUDE_PROVIDER_ID).map((a) => a.id);
  const pool = new Map((lists ?? []).map((row) => [row.accountId, row.models]));
  return accounts
    .filter((a) => a.connected && !a.needsReauth)
    .map((account): PanelModelCatalog => {
      const { id, providerId } = account;
      const label = panelAccountLabel(providerId, id, account.label, claude);
      const custom = isCustomApiProvider(providerId);
      const row: Omit<PanelModelCatalog, "status"> = {
        provider: custom ? "custom" : (allowanceProviderOf(providerId) ?? providerId),
        ...(label === undefined ? {} : { accountLabel: label }),
      };
      if (providerId !== CLAUDE_PROVIDER_ID || (account.claudeLogin && !account.access))
        row.billing = takesBudget(providerId) ? "pay_per_use" : "subscription";
      const available = pool.get(id);
      // A scheduled Pi refresh can fail while the account's own list still lands.
      const ownList = served.reads(providerId);
      const check = ownList ? undefined : pi.catalogCheck(id, providerId);
      const read = served.read(id);
      const readAt =
        providerId === ANTIGRAVITY_PROVIDER_ID
          ? antigravity.offerRead(id)
          : (read?.at ?? check?.checkedAt);
      if (readAt === "failed" || (ownList ? served.lastFailure(id) : check?.failed))
        return { ...row, status: "failed" };
      if (!account.enabled || !available || !vault.servesSync(id) || (ownList && !read))
        return { ...row, status: "unavailable" };
      const visible =
        read && new Set(read.models.filter((model) => !model.hidden).map((model) => model.id));
      const models = available.flatMap((model) =>
        model.provider === providerId &&
        (!visible || visible.has(model.id)) &&
        !account.modelHolds?.some((hold) => hold.model === model.id)
          ? [model.id]
          : [],
      );
      if (readAt === undefined) return { ...row, status: "fallback", models };
      return {
        ...row,
        status:
          !custom && (readAt > now || now - readAt >= CATALOG_REFRESH_EVERY_MS)
            ? "stale"
            : "current",
        readAt,
        models,
      };
    });
}
