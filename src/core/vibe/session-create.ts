import { randomBytes } from "node:crypto";
import { hostEnv } from "../hostEnv";
import type { JsonObject } from "../pi/vibeSeam";
import {
  describeScope,
  isSignedOut,
  readSessionAttestation,
  scopesConflict,
  signedOutMessage,
} from "./account";
import { AcpAbortError, AcpClient } from "./acp-client";
import { type McpParkedCall, planClientRequest, TerminalRegistry } from "./client-bridge";
import { maxVibeAutoCompactThreshold } from "./compaction";
import { toolResultTruncatedDisclosure } from "./disclosures";
import { readEnvVar } from "./env";
import { readAvailableCommandNames, type VibeCommandNames } from "./invocations";
import {
  type AcpMcpServerDescriptor,
  type PiMcpBridgeHandle,
  startPiMcpBridge,
} from "./mcp-bridge";
import {
  type AcpSessionLoadResult,
  type AcpUsage,
  readUsageMeta,
  supportsSessionClose,
} from "./protocol";
import { clearVibeModelsCache } from "./provider-models";
import {
  approveBridgeTool,
  describeLaunch,
  effectiveClientName,
  effectiveClientVersion,
  isClientMethodAdvertised,
  sessionKey,
} from "./session-runtime";
import {
  type ResumableSession,
  VibeAttestationError,
  type VibeProviderTurnOptions,
  type WarmSession,
} from "./session-types";
import { explainTurnError, mergeUsage, stripAnsi } from "./vibe";
import { buildStagedVibeEnv, stageVibeHome } from "./vibe-home";

export interface VibeSessionCreateHost {
  readonly fixedVibeHome?: string;
  setSessionVibeHome(path: string): void;
  holdForParkedCalls(session: WarmSession): void;
  clearPersisted(piSessionId?: string): Promise<void>;
}

export async function createWarmVibeSession(
  host: VibeSessionCreateHost,
  options: VibeProviderTurnOptions,
  bridgeKey: string,
  resume?: ResumableSession,
): Promise<WarmSession> {
  let sessionRef: WarmSession | undefined;
  let authMethodCount = 0;
  let loadingSessionId: string | undefined;
  let loadingUsage: AcpUsage | undefined;
  const terminals = new TerminalRegistry();
  const launchKey = describeLaunch(options);
  const clientName = effectiveClientName(options);
  const bridgeTools = options.bridgeTools ?? [];
  const commandNamesBySession = new Map<string, VibeCommandNames>();
  let mcpBridge: PiMcpBridgeHandle | undefined;
  let mcpServers: AcpMcpServerDescriptor[] | undefined;
  const baseEnv: NodeJS.ProcessEnv = options.env
    ? options.env
    : (() => {
        const env = { ...hostEnv() };
        if (host.fixedVibeHome) {
          for (const key of Object.keys(env)) {
            if (key.toUpperCase() === "VIBE_HOME" && key !== "VIBE_HOME") delete env[key];
          }
          env.VIBE_HOME = host.fixedVibeHome;
        }
        return env;
      })();
  const bridgeOnly = Boolean(readEnvVar(baseEnv, "VIBE_DEFAULT_AGENT") === "pi-bridge");
  const stagedHome = await stageVibeHome({
    env: baseEnv,
    shareSessions: true,
    model: options.model,
    autoCompactThreshold: maxVibeAutoCompactThreshold(options.contextWindow),
  });
  host.setSessionVibeHome(stagedHome.path);
  const stagedEnv = buildStagedVibeEnv({
    baseEnv,
    stagedHome: stagedHome.path,
    mode: "provider",
    bridge: bridgeTools.length > 0,
    bridgeOnly,
  });

  const client = new AcpClient({
    command: options.command,
    args: options.args,
    cwd: options.cwd,
    env: stagedEnv,
    abortGraceMs: options.abortGraceMs,
    capabilities: options.capabilities,
    onSessionUpdate: (sessionId, update) => {
      if (update.sessionUpdate === "available_commands_update") {
        const names = readAvailableCommandNames(update);
        if (names) {
          commandNamesBySession.set(sessionId, names);
          if (sessionRef && sessionId === sessionRef.sessionId) sessionRef.commandNames = names;
        }
        return;
      }
      if (sessionRef && sessionId === sessionRef.sessionId) {
        if (
          (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
          update.toolCallId
        ) {
          const title = stripAnsi(update.title ?? "").trim();
          if (title) {
            const titles = sessionRef.toolTitles;
            titles.delete(update.toolCallId);
            titles.set(update.toolCallId, title);
            if (titles.size > 500) {
              const oldest = titles.keys().next().value;
              if (oldest !== undefined) titles.delete(oldest);
            }
          }
        }
        if (sessionRef.active) {
          sessionRef.active.onUpdate(update);
        } else if (sessionRef.pending && sessionRef.bufferedUpdates.length < 2_000) {
          sessionRef.bufferedUpdates.push(update);
        }
        return;
      }
      if (
        loadingSessionId &&
        sessionId === loadingSessionId &&
        update.sessionUpdate === "usage_update"
      ) {
        const meta = readUsageMeta(update);
        if (meta) {
          loadingUsage = mergeUsage(loadingUsage, {
            inputTokens: meta.promptTokens,
            outputTokens: meta.completionTokens,
            totalTokens: meta.totalTokens,
            cachedReadTokens: meta.cachedTokens,
          });
        }
      }
    },
    onPermissionRequest: async (request) => {
      const bridgeOutcome = sessionRef ? approveBridgeTool(sessionRef, request) : undefined;
      if (bridgeOutcome) return bridgeOutcome;
      if (!sessionRef?.active) return { outcome: "cancelled" };
      return sessionRef.active.onPermission(request);
    },
    onClientTool: ({ method, params, deferred }) => {
      const session = sessionRef;
      const payload = (params ?? {}) as Record<string, unknown>;
      // Only serve the session we negotiated, and only the tools we advertised:
      // anything else would let the agent borrow authority Pi never granted.
      if (!session || payload.sessionId !== session.sessionId) {
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        deferred.fail(`${method} does not belong to this session`);
        return "deferred";
      }
      if (!isClientMethodAdvertised(method, session.bridgeKey)) {
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        deferred.fail(`${method} was not advertised by this client`);
        return "deferred";
      }

      const decision = planClientRequest({
        method,
        params: payload,
        deferred,
        terminals: session.terminals,
      });
      if (decision.kind === "immediate") {
        if (decision.error) {
          deferred.fail(decision.error);
        } else if (decision.result === undefined) {
          // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
          deferred.fail(`${method} is not supported by this client`);
        } else {
          deferred.settle(decision.result);
        }
        return "deferred";
      }

      // Park it: the turning point of this whole design. Vibe waits, this Pi
      // turn ends with a real tool call, and the result arrives on a later one.
      session.parkQueue.push(decision.call);
      // The wait starts now, not when the batch is handed to Pi: from this
      // moment the agent is blocked on us, so its silence is not its own.
      host.holdForParkedCalls(session);
      for (const wake of session.parkWaiters.splice(0)) wake();
      return "deferred";
    },
  });

  try {
    const init = await client.initialize(
      {
        name: clientName,
        // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
        title: "Pi",
        version: effectiveClientVersion(options),
      },
      { signal: options.signal },
    );
    authMethodCount = init.authMethods?.length ?? 0;
    const closeSupported = supportsSessionClose(init);
    if (bridgeTools.length > 0) {
      const onDisclosure = options.onDisclosure;
      mcpBridge = await startPiMcpBridge({
        tools: bridgeTools,
        onResultTruncated: onDisclosure
          ? ({ tool, chars, limit }) =>
              onDisclosure(toolResultTruncatedDisclosure(tool, chars, limit))
          : undefined,
      });
      mcpBridge.setParkHandler(({ callId, toolName, args }) => {
        const session = sessionRef;
        if (!session?.pending) return false;
        const parked: McpParkedCall = {
          id: `vibemcp-${randomBytes(8).toString("hex")}`,
          tool: toolName,
          arguments: args as JsonObject,
          bridgeCallId: callId,
        };
        session.parkQueue.push(parked);
        host.holdForParkedCalls(session);
        for (const wake of session.parkWaiters.splice(0)) wake();
        return true;
      });
      mcpServers = [mcpBridge.descriptor];
    }

    let sessionId: string;
    let loaded: AcpSessionLoadResult;
    if (resume) {
      if (init.agentCapabilities?.loadSession !== true) {
        throw new Error(`vibe-acp does not support session/load for ${resume.sessionId}`);
      }
      loadingSessionId = resume.sessionId;
      try {
        loaded = await client.loadSession(options.cwd, resume.sessionId, {
          signal: options.signal,
          timeoutMs: 60_000,
          ...(mcpServers ? { mcpServers } : {}),
        });
      } finally {
        loadingSessionId = undefined;
      }
      sessionId = resume.sessionId;
    } else {
      const created = await client.newSession(options.cwd, {
        signal: options.signal,
        ...(mcpServers ? { mcpServers } : {}),
      });
      sessionId = created.sessionId;
      loaded = created;
    }
    const configOptions = loaded.configOptions ?? [];
    const applied: WarmSession["applied"] = {};
    for (const id of ["mode", "model", "thinking"] as const) {
      const current = configOptions.find((option) => option.id === id)?.currentValue;
      if (typeof current === "string") applied[id] = current;
    }

    const attestation = await readSessionAttestation(client, sessionId, {
      signal: options.signal,
    });
    if (isSignedOut(attestation)) {
      clearVibeModelsCache();
      throw new VibeAttestationError(signedOutMessage(attestation));
    }
    if (resume?.scopeKey && scopesConflict(resume.scopeKey, attestation.scopeKey)) {
      clearVibeModelsCache();
      await host.clearPersisted(options.sessionId);
      throw new VibeAttestationError(
        `Mistral Vibe account changed since this session was saved (now ${describeScope(attestation.scope)}). Retry to start a fresh session under the current account, or run /vibe status refresh.`,
      );
    }
    sessionRef = {
      client,
      stagedHome,
      key: sessionKey(options.cwd, options.sessionId),
      sessionId,
      cwd: options.cwd,
      closeSupported,
      authMethodCount,
      configOptions,
      commandNames: commandNamesBySession.get(sessionId),
      doctor: {
        agent: {
          name: init.agentInfo?.name,
          title: init.agentInfo?.title,
          version: init.agentInfo?.version,
        },
        protocolVersion: init.protocolVersion,
        authMethods: (init.authMethods ?? []).map((method) => method.id),
        configOptions,
        attestation,
      },
      attestation,
      modes: loaded.modes?.availableModes ?? [],
      applied,
      ...(resume ? { sync: { ...resume.sync }, cumulativeUsage: loadingUsage } : {}),
      ...(mcpBridge ? { bridge: mcpBridge } : {}),
      bridgeKey,
      launchKey,
      terminals,
      bufferedUpdates: [],
      toolTitles: new Map(),
      parks: new Map(),
      parkQueue: [],
      parkWaiters: [],
      lastUpdateAt: Date.now(),
    };
    return sessionRef;
  } catch (error) {
    if (mcpBridge) await mcpBridge.close().catch(() => undefined);
    await client.dispose().catch(() => undefined);
    stagedHome.dispose();
    if (error instanceof AcpAbortError || error instanceof VibeAttestationError) throw error;
    throw explainTurnError(error, authMethodCount);
  }
}
