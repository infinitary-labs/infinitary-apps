import { ROUTED_SEARCH } from "@shared/webSearch";
import { createCrewmateTranscriptResolver } from "../observe/transcriptSource";
import { type AppPaths, crewmateSessionsDir } from "../paths";
import type { AccountVault } from "../pi/accountVault";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import { GENERATE_IMAGE_TOOL_NAME } from "../pi/generateImageTool";
import { createContextWindowLookup } from "../pi/modelCapability";
import type { PiAuthService } from "../pi/piAuth";
import { claudeStoreDirOf } from "../quota/homeQuota";
import { CrewActions } from "./crewActions";
import { CrewTranscripts } from "./crewTranscript";
import { CrewTurnSpans } from "./crewTurnSpans";
import { TaskTimeline, type TaskTimelineOptions } from "./taskTimeline";

/**
 * What each crewmate did, read from its kept sessions: the transcript a task
 * names, the record's Activity, its timeline and the Crewmate tab's
 * transcripts all read the same files.
 */
export function startHomeCrewRecords({
  paths,
  vault,
  auth,
  tasks,
  cards,
  modelLabel,
}: {
  paths: AppPaths;
  vault: AccountVault;
  auth: Pick<PiAuthService, "modelRuntime">;
  tasks: TaskTimelineOptions["tasks"];
  cards: NonNullable<TaskTimelineOptions["cards"]>;
  modelLabel: NonNullable<TaskTimelineOptions["modelLabel"]>;
}) {
  const recordDirOf = (taskId: string) => crewmateSessionsDir(paths, taskId);
  // A crewmate's transcript is its task's record: Pi's is the session file
  // itself, Claude's the app's copy under the session id the row holds,
  // else the client's own file in the account's store.
  const crewmateTranscript = createCrewmateTranscriptResolver({
    recordDirOf,
    backendOf: (accountId) => vault.backendIdOf(accountId),
    configDirOf: (accountId) => {
      try {
        return claudeStoreDirOf(vault, accountId);
      } catch {
        return undefined;
      }
    },
  });
  const crewActions = new CrewActions({
    recordDirOf,
    currentSession: (record) => crewmateTranscript(record).path,
    appTools: crewmateAppTools(),
  });
  const timeline = new TaskTimeline({
    tasks,
    modelLabel,
    cards,
    actions: (record) => crewActions.sourced(record),
  });
  // The status line's context window comes from the same model defs routing
  // reads, across the base runtime and every enabled Pi account's catalog.
  const contextWindowOf = createContextWindowLookup(() => {
    const runtimes = [auth.modelRuntime];
    try {
      runtimes.push(...vault.piModelRuntimes());
    } catch {
      // A broken account store must not hide the models auth knows.
    }
    return runtimes;
  });
  const crewTranscripts = new CrewTranscripts({
    recordDirOf,
    currentSession: (record) => crewmateTranscript(record).path,
    contextWindowOf,
  });
  const crewTurns = new CrewTurnSpans((record) => crewTranscripts.sessions(record));
  return { crewmateTranscript, crewActions, timeline, crewTranscripts, crewTurns };
}

/**
 * The crewmate tools whose calls are already the task's events, so the
 * Activity reader skips them. The routed `web_search` and `generate_image`
 * keep no task event of their own, so each reads as the crewmate's action
 * once it is answered.
 */
export function crewmateAppTools(): ReadonlySet<string> {
  return new Set(
    CREWMATE_TOOLS.map((tool) => tool.name).filter(
      (name) => name !== ROUTED_SEARCH.tool && name !== GENERATE_IMAGE_TOOL_NAME,
    ),
  );
}
