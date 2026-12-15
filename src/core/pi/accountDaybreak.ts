import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AccountView } from "@shared/accounts";
import { isCustomApiProvider } from "@shared/customApi";
import { type DaybreakSelection, supportsDaybreak } from "@shared/daybreak";
import { chatgptLoginId } from "../quota/providers/codex";
import type { AccountRecord } from "./accountRecord";
import type { AccountVaultOptions } from "./accountVaultOptions";
import { DaybreakFailure } from "./daybreakRequest";
import { daybreakRuntime } from "./daybreakRuntime";
import type { PiAccountBackend } from "./piAccountBackend";

type Owner = {
  get: (accountId: string) => AccountRecord | undefined;
  keeps: (account: AccountRecord) => boolean;
  source: (account: AccountRecord) => Promise<ModelRuntime>;
  custom: () => PiAccountBackend["custom"];
  noteLogin: (accountId: string, login: string | undefined) => boolean;
  discovery: () => AccountVaultOptions["daybreakDiscovery"];
};

/** Request-local policy state; AccountVault alone commits account metadata and login changes. */
export class AccountDaybreak {
  private readonly generations = new Map<string, number>();
  private readonly changes = new Map<string, number>();
  private readonly last = new Map<string, DaybreakSelection>();
  private readonly runtimes = new Map<string, { source: ModelRuntime; runtime: ModelRuntime }>();
  private readonly listeners = new Set<(selection: DaybreakSelection) => void>();

  constructor(private readonly owner: Owner) {}

  view(account: AccountRecord): NonNullable<AccountView["daybreak"]> {
    const discovery = this.owner.discovery();
    return {
      available: this.takes(account.id),
      enabled: account.daybreakBlue === true,
      ...(discovery ? { discovery: discovery(account.id) } : {}),
      ...(this.last.has(account.id) ? { last: this.last.get(account.id) } : {}),
    };
  }

  takes(accountId: string): boolean {
    const account = this.owner.get(accountId);
    if (!account) return false;
    if (account.providerId === "openai-codex") return true;
    if (!isCustomApiProvider(account.providerId)) return false;
    const route = this.owner.custom().requestRoute(accountId);
    return Boolean(
      route &&
        supportsDaybreak({ provider: account.providerId, api: route.protocol }, route.baseUrl),
    );
  }

  loginChanged(accountId: string): void {
    this.last.delete(accountId);
    this.generations.set(accountId, (this.generations.get(accountId) ?? 0) + 1);
  }

  forget(accountId: string): void {
    this.loginChanged(accountId);
    this.runtimes.delete(accountId);
  }

  onSelection(listener: (selection: DaybreakSelection) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async change(account: AccountRecord, on: boolean, commit: () => void): Promise<void> {
    const accountId = account.id;
    if (on && !this.takes(accountId)) throw new DaybreakFailure("unsupported-route");
    const change = (this.changes.get(accountId) ?? 0) + 1;
    this.changes.set(accountId, change);
    const generation = this.generations.get(accountId) ?? 0;
    if (on) {
      const login = isCustomApiProvider(account.providerId)
        ? this.owner.custom().credentialIdentity(accountId)
        : chatgptLoginId(
            (await (await this.owner.source(account)).getAuth(account.providerId))?.auth.apiKey ??
              "",
          );
      if (
        !login ||
        this.changes.get(accountId) !== change ||
        (this.generations.get(accountId) ?? 0) !== generation ||
        !this.owner.keeps(account)
      )
        throw new DaybreakFailure("changed-login");
      if (this.owner.noteLogin(accountId, login)) throw new DaybreakFailure("changed-login");
    }
    // No await separates the final identity check from the vault's commit; off commits synchronously.
    commit();
  }

  runtimeFor(account: AccountRecord): Promise<ModelRuntime> {
    const accountId = account.id;
    return this.owner.source(account).then((source) => {
      if (account.providerId !== "openai-codex" && !isCustomApiProvider(account.providerId))
        return source;
      const cached = this.runtimes.get(accountId);
      if (cached?.source === source) return cached.runtime;
      const runtime = daybreakRuntime(source, {
        prepare: async (model) => {
          if (isCustomApiProvider(account.providerId)) {
            this.owner.noteLogin(accountId, this.owner.custom().credentialIdentity(accountId));
            return undefined;
          }
          const resolved = await source.getAuth(model);
          const login = chatgptLoginId(resolved?.auth.apiKey ?? "");
          if (!login) throw new DaybreakFailure("changed-login");
          this.owner.noteLogin(accountId, login);
          // The identity and the credential used by this request must come from the same resolution.
          return {
            apiKey: resolved?.auth.apiKey,
            headers: resolved?.auth.headers,
            env: resolved?.env,
          };
        },
        read: () => ({
          accountId,
          enabled: this.owner.get(accountId)?.daybreakBlue === true,
          generation: this.generations.get(accountId) ?? 0,
        }),
        supports: (model) =>
          model.provider === account.providerId &&
          supportsDaybreak(model, this.owner.custom().requestRoute(accountId)?.baseUrl),
        record: (selection, snapshot) => {
          // A late completion belongs to the old login, not the replacement account's status.
          if (
            !this.owner.get(accountId) ||
            snapshot.generation !== (this.generations.get(accountId) ?? 0)
          )
            return;
          this.last.set(accountId, selection);
          for (const listener of this.listeners) listener(selection);
        },
      });
      this.runtimes.set(accountId, { source, runtime });
      return runtime;
    });
  }
}
