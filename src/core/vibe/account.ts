import * as m from "@shared/i18n/messages.generated";
import { AcpAbortError, AcpClient } from "./acp-client";
import {
  type AcpAccount,
  type AcpAuthStatus,
  type AcpIdentity,
  supportsSessionClose,
} from "./protocol";
import { explainTurnError, VibeAcpError } from "./vibe";

const ATTESTATION_TIMEOUT_MS = 5_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;

export interface VibeAccountScope {
  accountId?: string;
  workspaceId?: string;
  organizationId?: string;
  customDomain?: string;
  apiKeyPreview?: string;
}

export interface VibeAttestation {
  /** True when the agent answered at least one of `_auth/status`, `_identity/read`, or `_account/read`. */
  supported: boolean;
  authStatus?: AcpAuthStatus;
  account?: AcpAccount;
  scope?: VibeAccountScope;
  /** Stable key identifying the signed-in account/workspace/endpoint, when available. */
  scopeKey?: string;
  checkedAt: number;
}

export function buildAccountScope(
  authStatus?: AcpAuthStatus,
  identity?: AcpIdentity,
  account?: AcpAccount,
): VibeAccountScope | undefined {
  const scope: VibeAccountScope = {
    ...(identity?.id ? { accountId: identity.id } : {}),
    ...(identity?.workspace?.id ? { workspaceId: identity.workspace.id } : {}),
    ...(identity?.organization?.id ? { organizationId: identity.organization.id } : {}),
    ...(authStatus?.customDomain ? { customDomain: authStatus.customDomain } : {}),
    ...(account?.apiKey?.preview ? { apiKeyPreview: account.apiKey.preview } : {}),
  };
  return Object.keys(scope).length > 0 ? scope : undefined;
}

/**
 * Stable fingerprint of the signed-in principal and tenant.
 *
 * Returns `undefined` when no identifying field was reported (for example on an
 * older `vibe-acp` that does not implement `_identity/read` or `_account/read`),
 * so callers degrade gracefully instead of inventing false mismatches.
 */
export function scopeFingerprint(scope: VibeAccountScope | undefined): string | undefined {
  if (!scope) return undefined;
  const hasIdentity = Boolean(
    scope.accountId ||
      scope.workspaceId ||
      scope.organizationId ||
      scope.customDomain ||
      scope.apiKeyPreview,
  );
  if (!hasIdentity) return undefined;
  return JSON.stringify([
    scope.accountId ?? null,
    scope.workspaceId ?? null,
    scope.organizationId ?? null,
    scope.customDomain ?? null,
    scope.apiKeyPreview ?? null,
  ]);
}

export function scopesConflict(
  expectedKey: string | undefined,
  currentKey: string | undefined,
): boolean {
  return Boolean(expectedKey && currentKey && expectedKey !== currentKey);
}

/**
 * Keep the last known account scope when a later attestation read cannot
 * report one (an older agent, or a transient `_identity/read` /
 * `_account/read` failure). Dropping the previous scope would silently
 * disable conflict detection for the rest of the warm session.
 */
export function retainKnownScope(
  previous: VibeAttestation | undefined,
  fresh: VibeAttestation,
): VibeAttestation {
  if (!previous || fresh.scopeKey !== undefined) return fresh;
  if (!fresh.supported) return previous;
  return {
    ...fresh,
    ...(previous.scope ? { scope: previous.scope } : {}),
    ...(previous.scopeKey ? { scopeKey: previous.scopeKey } : {}),
  };
}

export function isSignedOut(attestation: VibeAttestation | undefined): boolean {
  if (!attestation?.supported) return false;
  if (attestation.authStatus?.authenticated === false) return true;
  const status = attestation.account?.status?.toLowerCase();
  return status === "missing_key" || status === "unauthorized";
}

export function signedOutMessage(attestation: VibeAttestation | undefined): string {
  const state = attestation?.authStatus?.authState;
  const configError = attestation?.authStatus?.configError;
  const details = [
    state ? `state: ${state}` : undefined,
    configError ? `config: ${configError}` : undefined,
  ].filter(Boolean);
  const detail = details.join("; ");
  return detail ? m.accountsVibeSignedOutDetail({ detail }) : m.accountsVibeSignedOut();
}

/**
 * Query `_auth/status`, `_identity/read`, and `_account/read` on an open ACP
 * connection. Individual unsupported or transient failures degrade to
 * `undefined` rather than failing a turn; aborts propagate.
 */
export async function readSessionAttestation(
  client: AcpClient,
  sessionId: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<VibeAttestation> {
  const timeoutMs = options.timeoutMs ?? ATTESTATION_TIMEOUT_MS;
  const reqOpts = { signal: options.signal, timeoutMs };

  const safe = async <T>(fn: () => Promise<T | undefined>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      if (options.signal?.aborted || error instanceof AcpAbortError) throw error;
      return undefined;
    }
  };

  const [authStatus, identity, account] = await Promise.all([
    safe(() => client.readAuthStatus(reqOpts)),
    safe(() => client.readIdentity(sessionId, reqOpts)),
    safe(() => client.readAccount(sessionId, reqOpts)),
  ]);

  const supported = Boolean(authStatus || identity || account);
  const scope = buildAccountScope(authStatus, identity, account);
  const scopeKey = scopeFingerprint(scope);
  return {
    supported,
    authStatus,
    account,
    scope,
    scopeKey,
    checkedAt: Date.now(),
  };
}

export interface DelegatedSignInPrompt {
  signInUrl: string;
  attemptId: string;
  expiresAt?: string;
}

export interface RunVibeLoginOptions {
  cwd: string;
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  clientName?: string;
  clientVersion?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onSignInUrl?: (prompt: DelegatedSignInPrompt) => void | Promise<void>;
}

export interface VibeLoginResult {
  method: "browser-auth-delegated" | "browser-auth";
  signInUrl?: string;
  attestation?: VibeAttestation;
}

/**
 * Run Vibe's delegated browser sign-in flow over ACP against the user's real
 * `VIBE_HOME`, then read back the resulting account/workspace attestation.
 */
export async function runVibeLogin(options: RunVibeLoginOptions): Promise<VibeLoginResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  let client: AcpClient | undefined;
  let sessionId: string | undefined;
  let closeSupported = false;
  let authMethodCount = 0;

  try {
    client = new AcpClient({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      env: options.env,
      capabilities: {
        _meta: { "browser-auth-delegated": true },
      },
    });
    const init = await client.initialize(
      {
        name: options.clientName ?? "pi",
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        title: "Pi",
        version: options.clientVersion ?? "unknown",
      },
      { signal: options.signal },
    );
    closeSupported = supportsSessionClose(init);
    const methods = init.authMethods ?? [];
    authMethodCount = methods.length;
    const methodIds = new Set(methods.map((m) => m.id));

    let usedMethod: "browser-auth-delegated" | "browser-auth";
    let signInUrl: string | undefined;

    if (methodIds.has("browser-auth-delegated")) {
      usedMethod = "browser-auth-delegated";
      const started = await client.authenticate(
        "browser-auth-delegated",
        { action: "start" },
        { signal: options.signal },
      );
      const delegated = readDelegatedMeta(started._meta);
      if (!delegated?.attemptId || !delegated.signInUrl) {
        throw new VibeAcpError(m.accountsVibeSignInUrlMissing());
      }
      signInUrl = delegated.signInUrl;
      await options.onSignInUrl?.({
        signInUrl: delegated.signInUrl,
        attemptId: delegated.attemptId,
        expiresAt: delegated.expiresAt,
      });
      await client.authenticate(
        "browser-auth-delegated",
        { action: "complete", attemptId: delegated.attemptId },
        { signal: options.signal, timeoutMs },
      );
    } else if (methodIds.has("browser-auth")) {
      usedMethod = "browser-auth";
      await client.authenticate("browser-auth", undefined, { signal: options.signal, timeoutMs });
    } else {
      throw new VibeAcpError(m.accountsVibeSignInUnavailable());
    }

    let attestation: VibeAttestation | undefined;
    try {
      const session = await client.newSession(options.cwd, { signal: options.signal });
      sessionId = session.sessionId;
      attestation = await readSessionAttestation(client, sessionId, { signal: options.signal });
    } catch (error) {
      if (options.signal?.aborted || error instanceof AcpAbortError) throw error;
    }

    return { method: usedMethod, signInUrl, attestation };
  } catch (error) {
    if (error instanceof VibeAcpError) throw error;
    throw explainTurnError(error, authMethodCount);
  } finally {
    if (client) {
      if (closeSupported && sessionId) {
        await client.closeSession(sessionId).catch(() => undefined);
      }
      await client.dispose().catch(() => undefined);
    }
  }
}

function readDelegatedMeta(
  meta: Record<string, unknown> | null | undefined,
): { attemptId?: string; signInUrl?: string; expiresAt?: string } | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const block = meta["browser-auth-delegated"];
  if (!block || typeof block !== "object") return undefined;
  const obj = block as Record<string, unknown>;
  return {
    attemptId: typeof obj.attemptId === "string" ? obj.attemptId : undefined,
    signInUrl: typeof obj.signInUrl === "string" ? obj.signInUrl : undefined,
    expiresAt: typeof obj.expiresAt === "string" ? obj.expiresAt : undefined,
  };
}

