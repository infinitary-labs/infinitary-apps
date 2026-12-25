import { admits, type SessionFactory } from "../session/session";
import { forgetVibeSessionCwd, rememberVibeSessionCwd } from "../vibe/sessionCwd";
import {
  controlProfileForModelProvider,
  MISTRAL_VIBE_CONTROL_PROFILE,
  PI_CONTROL_PROFILE,
} from "./controlProfile";
import type { PiSessionDeps } from "./session";

/**
 * The host can hold Pi's factory without loading a backend it may never use
 * (Claude seats and injected test sessions included). Only construction is
 * deferred: every open still reaches the real factory with the spec's
 * admission checks, its own session and its normal cleanup. A Vibe session
 * gets its followup-queue control profile, its workspace remembered for the
 * Vibe runtime and its workspace forgotten when it closes.
 */
export function createPiSessionFactory(deps: PiSessionDeps): SessionFactory {
  let implementation: Promise<SessionFactory> | undefined;
  return {
    backend: "pi",
    controlProfile: PI_CONTROL_PROFILE,
    controlProfileFor: controlProfileForModelProvider,
    open: async (spec) => {
      const profile = controlProfileForModelProvider(spec.model?.provider);
      if (!admits(profile, spec.needs)) {
        throw new Error(
          profile === PI_CONTROL_PROFILE
            ? "A Pi session cannot steer the way this session needs."
            : "Mistral Vibe cannot serve native steer; its control profile reports followup-queue only.",
        );
      }
      implementation ??= import("./session").then((module) => module.createPiSessionFactory(deps));
      const session = await (await implementation).open(
        profile === MISTRAL_VIBE_CONTROL_PROFILE ? { ...spec, needs: undefined } : spec,
      );
      if (profile !== MISTRAL_VIBE_CONTROL_PROFILE) return session;
      rememberVibeSessionCwd(session.sessionId, spec.cwd);
      const forget = () => forgetVibeSessionCwd(session.sessionId);
      void session.closed().then(forget, forget);
      return new Proxy(session, {
        get(target, property) {
          if (property === "controlProfile") return MISTRAL_VIBE_CONTROL_PROFILE;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
}
