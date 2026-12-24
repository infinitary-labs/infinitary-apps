import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CLIENT_MISSING } from "@shared/claudeClient";
import { MISTRAL_VIBE_PROVIDER_ID, type ProviderUnavailable } from "@shared/providers";
import {
  type AccountBackend,
  type AccountBinding,
  type AccountLoginRequest,
  type AccountRef,
  type AccountStatus,
  type LogoutOutcome,
  statusFromHealth,
} from "../accounts/accountBackend";
import type { CredentialHealth, RenewalOutcome } from "../accounts/credentialHealth";
import { hostEnv } from "../hostEnv";
import { createModelRuntime, refreshCatalogInBackground } from "../pi/modelRuntime";
import type { AuthInteractionBridge } from "../pi/piAuth";
import type { ModelRuntime } from "../pi/vibeSeam";
import {
  buildAccountScope,
  formatAccountStatusLines,
  isSignedOut,
  runVibeLogin,
  scopeFingerprint,
  signedOutMessage,
  type VibeAttestation,
} from "./account";
import { AcpAbortError, AcpClient } from "./acp-client";
import { readEnvVar } from "./env";
import { type AcpIdentity, type AcpInitializeResult, supportsSessionClose } from "./protocol";
import { createVibeRuntime } from "./provider";
import { clearVibeModelsCache, discoverVibeModels, isVibeAcpAvailable } from "./provider-models";
import {
  type PersistedVibeSession,
  type PersistedVibeSessionRecord,
  parsePersistedVibeSession,
  VibeSessionPool,
} from "./provider-session";
import { vibeSessionCwd } from "./sessionCwd";

/** The account's own Vibe home inside its vault folder. */
export const VIBE_HOME_DIR = "vibe";
export const VIBE_MISSING_TEXT =
  // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
  "Mistral Vibe's vibe-acp program is not installed on this computer.";
// i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
export const VIBE_SIGN_IN_TEXT = "Sign in to Mistral Vibe.";
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;

export type VibeAccountBackendOptions = {
  /** Base environment (tests pass a scratch PATH / VIBE_ACP_BIN); defaults to hostEnv(). */
  env?: () => NodeJS.ProcessEnv;
  /** Extra arguments passed to every `vibe-acp` invocation (tests, wrappers). */
  args?: string[];
  now?: () => number;
  clientVersion?: string;
  probeTimeoutMs?: number;
  loginTimeoutMs?: number;
  /** Called once a model-catalog refresh has settled (landed or not). */
  onCatalogRefreshed?: () => void;
  /** Called whenever a live attestation is read, including plan and monthly budget. */
  onAttestation?: (account: AccountRef, attestation: VibeAttestation) => void;
  onSignedOut?: (accountId: string) => void;
};

export const VIBE_HOME_DIR_NAME = VIBE_HOME_DIR;

/** Ensure the account's Vibe home exists as a private 0700 folder; return its path. */
export async function ensureVibeHome(accountDir: string): Promise<string> {
  const home = join(accountDir, VIBE_HOME_DIR);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700).catch(() => {
    // Windows and virtual filesystems may not support POSIX chmod.
  });
  return home;
}

export function vibeHomePath(accountDir: string): string {
  return join(accountDir, VIBE_HOME_DIR);
}

/** Where our Pi-session-to-Vibe-session mapping lives (not Vibe credential state). */
function sessionMapDir(accountDir: string): string {
  return join(accountDir, "pi-vibe-sessions");
}

function sessionMapFile(accountDir: string, piSessionId: string): string {
  const digest = createHash("sha256").update(piSessionId).digest("hex");
  return join(sessionMapDir(accountDir), `${digest}.json`);
}

/** Parse a persisted Vibe session mapping written by this app. */
async function readPersisted(
  accountDir: string,
  piSessionId: string,
): Promise<PersistedVibeSession | undefined> {
  try {
    const raw = await readFile(sessionMapFile(accountDir, piSessionId), "utf8");
    return parsePersistedVibeSession(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

async function writePersisted(
  accountDir: string,
  piSessionId: string,
  record: PersistedVibeSessionRecord,
): Promise<void> {
  try {
    const dir = sessionMapDir(accountDir);
    const file = sessionMapFile(accountDir, piSessionId);
    if (record.version === 1 && "cleared" in record && record.cleared === true) {
      await rm(file, { force: true });
      return;
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Persistence is an optimization; a mapping write must never break a turn.
  }
}

async function clearPersistedForAccount(accountDir: string): Promise<void> {
  await rm(sessionMapDir(accountDir), { recursive: true, force: true }).catch(() => undefined);
}

export function accountEnv(
  accountDir: string,
  base: NodeJS.ProcessEnv = hostEnv(),
): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(cleaned)) {
    if (key.toUpperCase() === "VIBE_HOME" && key !== "VIBE_HOME") delete cleaned[key];
  }
  cleaned.VIBE_HOME = vibeHomePath(accountDir);
  return cleaned;
}

/** The optional install sentence for a computer without `vibe-acp`. */
export function vibeUnavailable(installed: boolean): ProviderUnavailable | undefined {
  if (installed) return undefined;
  return {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    note: "Mistral Vibe is not installed",
    detail: VIBE_MISSING_TEXT,
  };
}

/**
 * The account backend for Mistral Vibe, running as a Pi provider over the
 * installed `vibe-acp` agent.
 *
 * Each account has its own `VIBE_HOME` inside its vault folder (0700), owned
 * by `vibe-acp`. Infinitary never reads, copies, or parses Vibe's credential
 * files. Sign-in, status, logout and usage go over ACP; `_auth/status` and
 * `_account/read` answer without a model prompt.
 */
export class VibeAccountBackend implements AccountBackend {
  readonly id = "pi" as const;
  readonly providers = [MISTRAL_VIBE_PROVIDER_ID] as const;
  private readonly envBase: () => NodeJS.ProcessEnv;
  private readonly args: string[];
  private readonly loginTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly clientVersion: string;
  private readonly options: VibeAccountBackendOptions;
  private readonly runtimes = new Map<string, Promise<ModelRuntime>>();
  private readonly pools = new Map<string, VibeSessionPool>();
  private readonly ready = new Map<string, ModelRuntime>();
  private readonly adopted = new Set<string>();
  private readonly accountDirs = new Map<string, string>();
  private readonly discoveredAt = new Map<string, number>();

  constructor(options: VibeAccountBackendOptions = {}) {
    this.options = options;
    this.envBase = options.env ?? (() => hostEnv());
    this.args = options.args ?? [];
    this.loginTimeoutMs = options.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.clientVersion = options.clientVersion ?? "0.0.0";
  }

  /** Let the home service attach its quota/cut-off observers after construction. */
  observe(observers: Pick<VibeAccountBackendOptions, "onAttestation" | "onSignedOut">): void {
    this.options.onAttestation = observers.onAttestation;
    this.options.onSignedOut = observers.onSignedOut;
  }

  private envFor(accountDir: string): NodeJS.ProcessEnv {
    return accountEnv(accountDir, this.envBase());
  }

  private installed(env: NodeJS.ProcessEnv): boolean {
    return isVibeAcpAvailable(readEnvVar(env, "VIBE_ACP_BIN"), env);
  }

  authTypes(providerId: string): ("oauth" | "api_key")[] {
    if (providerId !== MISTRAL_VIBE_PROVIDER_ID) return [];
    return this.installed(this.envFor("")) ? ["oauth"] : [];
  }

  unavailable(): ProviderUnavailable | undefined {
    return vibeUnavailable(this.installed(this.envFor("")));
  }

  async login(request: AccountLoginRequest): Promise<void> {
    if (request.type !== "oauth") throw new Error("Mistral Vibe signs in with a browser.");
    const env = this.envFor(request.dir);
    await ensureVibeHome(request.dir);
    if (!this.installed(env)) throw new Error(VIBE_MISSING_TEXT);
    const bridge: AuthInteractionBridge = request.bridge;
    const result = await runVibeLogin({
      cwd: request.dir,
      command: readEnvVar(env, "VIBE_ACP_BIN"),
      args: this.args,
      env,
      clientName: "infinitary",
      clientVersion: this.clientVersion,
      timeoutMs: this.loginTimeoutMs,
      ...(bridge.signal ? { signal: bridge.signal } : {}),
      onSignInUrl: async (prompt) => {
        const notice = {
          providerId: request.providerId,
          accountId: request.accountId,
          kind: "auth_url" as const,
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          message: "Finish signing in with Mistral Vibe in your browser.",
          url: prompt.signInUrl,
        };
        let opening: Promise<void>;
        try {
          opening = bridge.openExternal(prompt.signInUrl);
        } catch {
          bridge.notify(notice);
          bridge.notify({ ...notice, openFailed: true });
          return;
        }
        bridge.notify(notice);
        void opening.catch(() => {
          bridge.notify({ ...notice, openFailed: true });
        });
      },
    });
    const attestation = result.attestation;
    if (attestation?.supported && isSignedOut(attestation)) {
      throw new Error(signedOutMessage(attestation));
    }
    // A fresh sign-in replaces whatever credential, cached discovery and warm
    // workers the account had before; build its runtime and start discovery.
    clearVibeModelsCache();
    this.forget(request.accountId);
    this.accountDirs.set(request.accountId, request.dir);
    if (attestation) this.noteAttestation(request, attestation);
    await this.runtimeFor(request).catch(() => undefined);
  }

  async logout(account: AccountRef): Promise<LogoutOutcome | undefined> {
    const env = this.envFor(account.dir);
    await clearPersistedForAccount(account.dir);
    if (this.installed(env)) {
      const client = new AcpClient({
        command: readEnvVar(env, "VIBE_ACP_BIN"),
        args: this.args,
        cwd: account.dir,
        env,
      });
      try {
        await client.initialize(
          { name: "infinitary", title: "Infinitary", version: this.clientVersion },
          { timeoutMs: this.probeTimeoutMs },
        );
        await client.logout({ timeoutMs: this.probeTimeoutMs });
      } catch {
        // Best effort upstream; vault deletion is the guarantee.
      } finally {
        await client.dispose().catch(() => undefined);
      }
    }
    return undefined;
  }

  async renew(): Promise<RenewalOutcome> {
    return { outcome: "unsupported" };
  }

  /**
   * Read `_auth/status`, and when signed in `_identity/read` and
   * `_account/read` using one ACP connection and a session with no prompt.
   */
  async attest(account: AccountRef, signal?: AbortSignal): Promise<VibeAttestation> {
    this.accountDirs.set(account.accountId, account.dir);
    const env = this.envFor(account.dir);
    await ensureVibeHome(account.dir);
    const timeout = AbortSignal.timeout(this.probeTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const client = new AcpClient({
      command: readEnvVar(env, "VIBE_ACP_BIN"),
      args: this.args,
      cwd: account.dir,
      env,
    });
    let sessionId: string | undefined;
    let closeSupported = false;
    try {
      const init: AcpInitializeResult = await client.initialize(
        { name: "infinitary", title: "Infinitary", version: this.clientVersion },
        { signal: combined, timeoutMs: this.probeTimeoutMs },
      );
      closeSupported = supportsSessionClose(init);
      let authStatus: Awaited<ReturnType<AcpClient["readAuthStatus"]>>;
      try {
        authStatus = await client.readAuthStatus({
          signal: combined,
          timeoutMs: this.probeTimeoutMs,
        });
      } catch (error) {
        if (signal?.aborted || error instanceof AcpAbortError) throw error;
        // Older Vibe builds lack the extension: fall through to the session reads.
        authStatus = undefined;
      }
      if (authStatus?.authenticated === false) {
        const scope = buildAccountScope(authStatus, undefined, undefined);
        return {
          supported: true,
          authStatus,
          scope,
          scopeKey: scopeFingerprint(scope),
          checkedAt: Date.now(),
        };
      }
      let identity: AcpIdentity | undefined;
      let acct: VibeAttestation["account"];
      try {
        const session = await client.newSession(account.dir, { signal: combined });
        sessionId = session.sessionId;
        const [id, accountData] = await Promise.all([
          client.readIdentity(sessionId, { signal: combined, timeoutMs: this.probeTimeoutMs }),
          client.readAccount(sessionId, { signal: combined, timeoutMs: this.probeTimeoutMs }),
        ]);
        identity = id;
        acct = accountData;
      } catch (error) {
        if (signal?.aborted || error instanceof AcpAbortError) throw error;
        if (authStatus?.authenticated !== true) throw error;
      }
      const scope = buildAccountScope(authStatus, identity, acct);
      return {
        supported: Boolean(authStatus || identity || acct),
        ...(authStatus ? { authStatus } : {}),
        ...(acct ? { account: acct } : {}),
        scope,
        scopeKey: scopeFingerprint(scope),
        checkedAt: Date.now(),
      };
    } finally {
      if (sessionId && closeSupported) {
        await client.closeSession(sessionId).catch(() => undefined);
      }
      await client.dispose().catch(() => undefined);
    }
  }

  private noteAttestation(account: AccountRef, attestation: VibeAttestation): void {
    if (isSignedOut(attestation)) {
      this.options.onSignedOut?.(account.accountId);
      return;
    }
    this.options.onAttestation?.(account, attestation);
  }

  async health(account: AccountRef): Promise<CredentialHealth> {
    this.accountDirs.set(account.accountId, account.dir);
    const env = this.envFor(account.dir);
    if (!this.installed(env)) {
      return { state: "degraded", reason: CLIENT_MISSING, detail: VIBE_MISSING_TEXT };
    }
    // Like Pi's per-account health read, make sure the account's own runtime
    // exists so the served model list can settle beside the sign-in state.
    await this.runtimeFor(account).catch(() => undefined);
    try {
      const attestation = await this.attest(account);
      if (isSignedOut(attestation)) {
        this.options.onSignedOut?.(account.accountId);
        return { state: "unsigned", detail: VIBE_SIGN_IN_TEXT };
      }
      if (!attestation.supported) {
        return {
          state: "degraded",
          reason: "unavailable",
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          detail: "Mistral Vibe did not report its sign-in status.",
        };
      }
      this.options.onAttestation?.(account, attestation);
      const plan = attestation.account?.plan;
      const planLabel = plan ? (plan.title ?? plan.name) : undefined;
      return {
        state: "healthy",
        authType: "oauth",
        ...(planLabel ? { identity: { plan: planLabel } } : {}),
      };
    } catch (error) {
      if (error instanceof AcpAbortError) return { state: "unsigned", detail: VIBE_SIGN_IN_TEXT };
      return {
        state: "degraded",
        reason: "probe_failed",
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        detail: "Mistral Vibe could not be asked about its sign-in.",
      };
    }
  }

  async status(account: AccountRef): Promise<AccountStatus> {
    return statusFromHealth(await this.health(account));
  }

  binding(account: AccountRef): AccountBinding {
    return {
      via: "pi-runtime",
      authPath: join(account.dir, "runtime-auth.json"),
      modelsPath: join(account.dir, "runtime-models.json"),
    };
  }

  async runtimeFor(account: AccountRef): Promise<ModelRuntime> {
    this.accountDirs.set(account.accountId, account.dir);
    const existing = this.runtimes.get(account.accountId);
    if (existing) return existing;
    const work = this.buildRuntime(account);
    this.runtimes.set(account.accountId, work);
    try {
      const runtime = await work;
      if (this.runtimes.get(account.accountId) === work) {
        this.ready.set(account.accountId, runtime);
      }
      return runtime;
    } catch (error) {
      if (this.runtimes.get(account.accountId) === work) {
        this.runtimes.delete(account.accountId);
      }
      throw error;
    }
  }

  private async buildRuntime(account: AccountRef): Promise<ModelRuntime> {
    const home = await ensureVibeHome(account.dir);
    const env = this.envFor(account.dir);
    const pool = new VibeSessionPool({
      vibeHome: home,
      onPersist: (record: PersistedVibeSessionRecord, piSessionId?: string) =>
        piSessionId ? writePersisted(account.dir, piSessionId, record) : undefined,
    });
    this.pools.set(account.accountId, pool);
    const { provider } = createVibeRuntime({
      pool,
      env,
      args: this.args,
      getCwd: () => account.dir,
      getCwdForSession: (piSessionId) => vibeSessionCwd(piSessionId),
      getSettings: () => ({}),
      discoverModels: async (options) => {
        const models = await discoverVibeModels(options);
        if (models.length > 0) this.discoveredAt.set(account.accountId, Date.now());
        return models;
      },
      onBeforeTurn: async (piSessionId, cwd) => {
        const key = `${account.accountId}:${piSessionId}`;
        if (this.adopted.has(key)) return;
        this.adopted.add(key);
        const record = await readPersisted(account.dir, piSessionId);
        if (record) await pool.adoptPersisted(cwd, piSessionId, record);
      },
    });
    const runtime = await createModelRuntime({
      authPath: join(account.dir, "runtime-auth.json"),
      modelsPath: join(account.dir, "runtime-models.json"),
      connectionProvider: MISTRAL_VIBE_PROVIDER_ID,
      nativeProviders: [provider],
      ...(this.options.onCatalogRefreshed
        ? { onCatalogRefreshed: this.options.onCatalogRefreshed }
        : {}),
    });
    // Registration discovered the live catalog; a refresh settles the catalog
    // snapshot and tells the host's model lists (same callback as Pi's).
    void refreshCatalogInBackground(runtime, this.options.onCatalogRefreshed);
    return runtime;
  }

  settledRuntime(accountId: string): ModelRuntime | undefined {
    return this.ready.get(accountId);
  }

  async refreshCatalog(
    account: { accountId: string; providerId: string; dir?: string },
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    if (account.providerId !== MISTRAL_VIBE_PROVIDER_ID) return false;
    const dir = account.dir ?? this.accountDirs.get(account.accountId);
    if (dir) this.accountDirs.set(account.accountId, dir);
    let runtime = this.ready.get(account.accountId);
    if (!runtime && options.force) {
      const pending = this.runtimes.get(account.accountId);
      runtime = pending
        ? await pending.catch(() => undefined)
        : dir
          ? await this.runtimeFor({
              accountId: account.accountId,
              providerId: account.providerId,
              dir,
            }).catch(() => undefined)
          : undefined;
    }
    return runtime
      ? refreshCatalogInBackground(runtime, this.options.onCatalogRefreshed, options)
      : false;
  }

  catalogDate(account: Pick<AccountRef, "accountId">): Promise<number | undefined> {
    return Promise.resolve(this.discoveredAt.get(account.accountId));
  }

  forget(accountId: string): void {
    const pool = this.pools.get(accountId);
    if (pool) void pool.reset().catch(() => undefined);
    this.pools.delete(accountId);
    this.runtimes.delete(accountId);
    this.ready.delete(accountId);
    this.accountDirs.delete(accountId);
    this.discoveredAt.delete(accountId);
    for (const key of [...this.adopted]) {
      if (key.startsWith(`${accountId}:`)) this.adopted.delete(key);
    }
  }

  async settled(accountId: string): Promise<void> {
    await this.runtimes.get(accountId)?.then(
      () => undefined,
      () => undefined,
    );
  }
}

/** The plan and budget status lines for a live attestation. */
export function vibeStatusLines(attestation: VibeAttestation | undefined): string[] {
  return formatAccountStatusLines(attestation);
}
