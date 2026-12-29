import type { AccountBackend } from "../accounts/accountBackend";
import { hostEnv } from "../hostEnv";
import { DSH_PROVIDER_ID, dshCatalogRoutes } from "./dshCatalog";

/**
 * The DSH row's account backend. DSH keeps its own credential store, so this
 * backend never logs in, never renews and never hands out a secret; it only
 * tells the provider list whether a DSH profile with at least one routed
 * model is present on this computer.
 */
export class DshAccountBackend implements AccountBackend {
  readonly id = "dsh" as const;

  authTypes(): ("oauth" | "api_key")[] {
    return [];
  }

  unavailable() {
    return {
      // i18n-exempt: developer-facing provider row
      note: "DeepSeek Harness is not configured here.",
      // i18n-exempt: developer-facing provider row
      detail:
        "Set up a DSH profile with a model provider (for example in DSH Settings), then reopen Infinitary.",
    };
  }

  async login(): Promise<void> {
    throw new Error("DeepSeek Harness models use the DSH profile's own sign-in.");
  }

  async logout() {
    return undefined;
  }

  async health() {
    const configured = (await dshCatalogRoutes(hostEnv())).length > 0;
    return configured ? { state: "healthy" as const } : { state: "unsigned" as const };
  }

  async renew() {
    return { outcome: "unsupported" as const };
  }

  async status() {
    return { connected: (await dshCatalogRoutes(hostEnv())).length > 0 };
  }

  binding() {
    return { via: "pi-runtime" as const, authPath: "", modelsPath: "" };
  }
}

export { DSH_PROVIDER_ID };
