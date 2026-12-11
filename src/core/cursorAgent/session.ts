import { PolicyLocked } from "@shared/managedPolicy";
import {
  admits,
  LOCAL_MACHINE_ID,
  type ModelSession,
  type SessionFactory,
  type SessionSpec,
} from "../session/session";
import {
  CURSOR_AGENT_CREW_PROFILE,
  CURSOR_AGENT_WORDS,
  CursorAgentSession,
  type CursorAgentSessionDeps,
} from "./cursorAgentSession";

/**
 * The Cursor backend's `SessionFactory` (outside request #379;
 * docs/cursor-agent-client.md): crewmates only, on this computer's own
 * installed Grok Build, on the Cursor sign-in the program keeps in the
 * account's own folder. The first mate's seat and the one-shot roles are
 * refused, so they stay on the backends that serve them.
 */
export function createCursorAgentSessionFactory(deps: CursorAgentSessionDeps): SessionFactory {
  return {
    backend: "cursor-agent",
    controlProfile: CURSOR_AGENT_CREW_PROFILE,
    async open(spec: SessionSpec): Promise<ModelSession> {
      if (spec.binding.backend !== "cursor-agent") {
        // i18n-exempt: an Error's raw text for developers, as Antigravity's
        throw new Error(`The Cursor backend cannot open a ${spec.binding.backend} session.`);
      }
      if (spec.machine !== LOCAL_MACHINE_ID) {
        // i18n-exempt: an Error's raw text for developers, as Antigravity's
        throw new Error(`A Cursor session cannot run on machine ${spec.machine}.`);
      }
      if (!admits(CURSOR_AGENT_CREW_PROFILE, spec.needs)) {
        // i18n-exempt: an Error's raw text for developers, as Antigravity's
        throw new Error("A Cursor session cannot steer the way this session needs.");
      }
      // The program's own tools cannot be fenced (`providerFencesReaders`), so
      // a reader's session is refused before the program starts.
      if (spec.fenced) throw new Error(CURSOR_AGENT_WORDS.noReader);
      // The program loads a working copy's own skills itself, and the
      // isolation check lets those in (docs/cursor-agent-client.md), so under
      // the policy it starts no crewmate at all, as Antigravity.
      if (spec.noRepositorySkills)
        throw new PolicyLocked("disableRepositorySkills", CURSOR_AGENT_WORDS.repositorySkillsOff);
      return CursorAgentSession.open(spec, deps);
    },
  };
}
