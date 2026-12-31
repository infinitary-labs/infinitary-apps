import * as m from "@shared/i18n/messages.generated";
import type { AccountBackend } from "../accounts/accountBackend";
import { hostEnv } from "../hostEnv";
import { DSH_PROVIDER_ID } from "./dshBridge";
import { dshCatalogRoutes } from "./dshCatalog";

/**
 * The DSH row's account backend. DSH keeps its own credential store, so this
 * backend never logs in, never renews and never hands out a secret; it only
 * tells the provider list whether a DSH profile with at least one routed
 * model is present on this computer.
 */
export class DshAccountBackend implements AccountBackend {
  readonly id = "dsh" as const;

  /** Last known configured state: whether the DSH profile serves at least one route. */
  private configured: boolean | undefined;

  constructor(
    private readonly routes: () => Promise<unknown[]> = () => dshCatalogRoutes(hostEnv()),
    /**
     * A synchronous answer to "is DSH configured?", when the caller already
     * holds it (the model runtime's registered DSH catalog). Consulted before
     * the last `check()` answer.
     */
    private readonly known?: () => boolean,
  ) {}

  authTypes(): ("oauth" | "api_key")[] {
    return [];
  }

  /**
   * The DSH row has no way in: its sign-in and models are DeepSeek
   * Harness's own, so the chip stays listed as a subscription target and
   * says so. A profile with no routed model yet says that instead.
   */
  unavailable() {
    if (this.isConfigured())
      return {
        note: m.accountsDshOwnSignInNote(),
        detail: m.accountsDshOwnSignInDetail(),
      };
    return {
      // i18n-exempt: developer-facing provider row
      note: "DeepSeek Harness is not configured here.",
      // i18n-exempt: developer-facing provider row
      detail:
        "Set up a DSH profile with a model provider (for example in DSH Settings), then reopen Infinitary.",
    };
  }

  /** Whether the DSH profile serves at least one model route. */
  isConfigured(): boolean {
    return this.known?.() === true || this.configured === true;
  }

  /** Checks the DSH profile and remembers whether it serves models. */
  async check(): Promise<boolean> {
    const configured = (await this.routes()).length > 0;
    this.configured = configured;
    return configured;
  }

  async login(): Promise<void> {
    throw new Error("DeepSeek Harness models use the DSH profile's own sign-in.");
  }

  async logout() {
    return undefined;
  }

  async health() {
    const configured = await this.check();
    return configured ? { state: "healthy" as const } : { state: "unsigned" as const };
  }

  async renew() {
    return { outcome: "unsupported" as const };
  }

  async status() {
    return { connected: await this.check() };
  }

  binding() {
    return { via: "pi-runtime" as const, authPath: "", modelsPath: "" };
  }
}

export { DSH_PROVIDER_ID };
