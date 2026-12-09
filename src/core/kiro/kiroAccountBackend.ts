import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { promisify } from "node:util";
import type {
  AccountBackend,
  AccountBinding,
  AccountLoginRequest,
  AccountRef,
  AccountStatus,
  LogoutOutcome,
} from "../accounts/accountBackend";
import { statusFromHealth } from "../accounts/accountBackend";
import type { CredentialHealth, RenewalOutcome, RenewReason } from "../accounts/credentialHealth";
import { hostEnv } from "../hostEnv";

const execFileAsync = promisify(execFile);
export const KIRO_PROVIDER_ID = "kiro";

export type KiroModel = { id: string; name?: string };
export type KiroCommand = (
  args: readonly string[],
  root: string,
  env?: NodeJS.ProcessEnv,
) => Promise<string>;

export type KiroAccountBackendOptions = {
  command?: string;
  run?: KiroCommand;
  env?: () => NodeJS.ProcessEnv;
};

type KiroIdentity = { label?: string; plan?: string; organization?: string };
type KiroProbe = { identity?: KiroIdentity; models?: KiroModel[]; expiresAt?: number };

/**
 * Runs Kiro with an account-specific vendor data root. The backend only keeps
 * the root location and parses public command results; credential files remain
 * owned and read by Kiro.
 */
export class KiroAccountBackend implements AccountBackend {
  readonly id = "kiro" as const;
  private readonly command: string;
  private readonly runCommand: KiroCommand;
  private readonly env: () => NodeJS.ProcessEnv;
  private readonly probes = new Map<string, KiroProbe>();

  constructor(options: KiroAccountBackendOptions = {}) {
    this.command = options.command ?? "kiro-cli";
    this.env = options.env ?? (() => hostEnv());
    this.runCommand = options.run ?? ((args, root) => this.run(args, root));
  }

  authTypes(providerId: string): ("oauth" | "api_key")[] {
    return providerId === KIRO_PROVIDER_ID ? ["oauth"] : [];
  }

  async login(request: AccountLoginRequest): Promise<void> {
    if (request.providerId !== KIRO_PROVIDER_ID || request.type !== "oauth")
      throw new Error("This provider uses its own sign-in.");
    mkdirSync(request.dir, { recursive: true, mode: 0o700 });
    const output = await this.runCommand(["login"], request.dir, this.vendorEnv(request.dir));
    const probe = parseProbe(output);
    this.probes.set(request.accountId, probe);
    await this.discoverModels(request);
  }

  async logout(account: AccountRef): Promise<LogoutOutcome | undefined> {
    try {
      await this.runCommand(["logout"], account.dir, this.vendorEnv(account.dir));
      this.probes.delete(account.accountId);
      return { login: "signed-out" };
    } catch {
      return { login: "not-signed-out" };
    }
  }

  async health(account: AccountRef): Promise<CredentialHealth> {
    try {
      const probe = parseProbe(
        await this.runCommand(
          ["whoami", "--format", "json"],
          account.dir,
          this.vendorEnv(account.dir),
        ),
      );
      this.probes.set(account.accountId, probe);
      return {
        state: "healthy",
        authType: "oauth",
        ...(probe.identity ? { identity: probe.identity } : {}),
        ...(probe.expiresAt !== undefined ? { expiresAt: probe.expiresAt } : {}),
      };
    } catch (error) {
      if (isUnsigned(error)) return { state: "unsigned" };
      return { state: "degraded", reason: "unavailable" };
    }
  }

  async renew(_account: AccountRef, _reason: RenewReason): Promise<RenewalOutcome> {
    return { outcome: "unsupported" };
  }

  async status(account: AccountRef): Promise<AccountStatus> {
    return statusFromHealth(await this.health(account));
  }

  binding(account: AccountRef): AccountBinding {
    return { via: "kiro-root", rootDir: account.dir };
  }

  async discoverModels(account: AccountRef): Promise<KiroModel[]> {
    try {
      const probe = parseProbe(
        await this.runCommand(
          ["chat", "--list-models", "--format", "json"],
          account.dir,
          this.vendorEnv(account.dir),
        ),
      );
      const previous = this.probes.get(account.accountId);
      const merged = { ...previous, ...probe };
      this.probes.set(account.accountId, merged);
      return merged.models ?? [];
    } catch {
      return this.probes.get(account.accountId)?.models ?? [];
    }
  }

  models(accountId: string): KiroModel[] {
    return [...(this.probes.get(accountId)?.models ?? [])];
  }

  forget(accountId: string): void {
    this.probes.delete(accountId);
  }

  private async run(args: readonly string[], root: string): Promise<string> {
    const { stdout } = await execFileAsync(this.command, [...args], {
      env: this.vendorEnv(root),
      maxBuffer: 256 * 1024,
    });
    return stdout;
  }

  private vendorEnv(root: string): NodeJS.ProcessEnv {
    return { ...this.env(), KIRO_HOME: root, XDG_DATA_HOME: root };
  }
}

function parseProbe(output: string): KiroProbe {
  if (!output.trim()) return {};
  const value: unknown = parseJsonPrefix(output);
  if (!value || typeof value !== "object") throw new Error("Kiro returned an invalid response.");
  const record = value as Record<string, unknown>;
  const identityValue = record.identity ?? record.user;
  const identity =
    identityValue && typeof identityValue === "object"
      ? pickIdentity(identityValue as Record<string, unknown>)
      : pickIdentity(record);
  const modelsValue = record.models;
  const models = Array.isArray(modelsValue)
    ? modelsValue.flatMap((entry) => {
        if (typeof entry === "string") return [{ id: entry }];
        if (!entry || typeof entry !== "object") return [];
        const item = entry as {
          id?: unknown;
          model_id?: unknown;
          name?: unknown;
          model_name?: unknown;
        };
        const id = typeof item.model_id === "string" ? item.model_id : item.id;
        if (typeof id !== "string") return [];
        const name = typeof item.model_name === "string" ? item.model_name : item.name;
        return [{ id, ...(typeof name === "string" ? { name } : {}) }];
      })
    : undefined;
  const expiresAt = typeof record.expiresAt === "number" ? record.expiresAt : undefined;
  return {
    ...(identity ? { identity } : {}),
    ...(models ? { models } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

function parseJsonPrefix(output: string): unknown {
  const start = output.search(/[\\[{]/);
  if (start < 0) throw new Error("Kiro returned an invalid response.");
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < output.length; index += 1) {
    const character = output[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character === "{" || character === "[") depth += 1;
    if (character === "}" || character === "]") {
      depth -= 1;
      if (depth === 0) return JSON.parse(output.slice(start, index + 1));
    }
  }
  throw new Error("Kiro returned an incomplete response.");
}

function pickIdentity(record: Record<string, unknown>): KiroIdentity | undefined {
  const identity = {
    ...(typeof record.label === "string" ? { label: record.label } : {}),
    ...(typeof record.email === "string" ? { label: record.email } : {}),
    ...(typeof record.plan === "string" ? { plan: record.plan } : {}),
    ...(typeof record.organization === "string" ? { organization: record.organization } : {}),
  };
  return Object.keys(identity).length ? identity : undefined;
}

function isUnsigned(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not signed in|not logged in|unauthori[sz]ed|no credential|signed out/i.test(message);
}
