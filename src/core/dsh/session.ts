import {
  admits,
  LOCAL_MACHINE_ID,
  type ModelSession,
  type SessionFactory,
  type SessionSpec,
} from "../session/session";
import { DSH_CONTROL_PROFILE, DshSession, type DshSessionDeps } from "./dshSession";

export { DSH_CONTROL_PROFILE } from "./dshSession";

/**
 * The DeepSeek Harness backend's `SessionFactory`: every role the app opens
 * (a crewmate, the first mate's seat and the one-shot questions) runs on a
 * `dsh --profile sdk` runtime on this computer, on the DSH profile's own
 * sign-in and providers. A session on another computer is refused
 * (`taskPlacement.ts` refuses a DSH crewmate there).
 */
export function createDshSessionFactory(deps: DshSessionDeps): SessionFactory {
  return {
    backend: "dsh",
    controlProfile: DSH_CONTROL_PROFILE,
    async open(spec: SessionSpec): Promise<ModelSession> {
      if (spec.binding.backend !== "dsh") {
        throw new Error(
          `The DeepSeek Harness backend cannot open a ${spec.binding.backend} session.`,
        );
      }
      if (spec.machine !== LOCAL_MACHINE_ID) {
        throw new Error(`A DeepSeek Harness session cannot run on machine ${spec.machine}.`);
      }
      if (!admits(DSH_CONTROL_PROFILE, spec.needs)) {
        throw new Error("A DeepSeek Harness session cannot steer the way this session needs.");
      }
      return DshSession.open(spec, deps);
    },
  };
}
