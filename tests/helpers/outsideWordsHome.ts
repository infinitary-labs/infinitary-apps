import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeSessionFolders } from "@core/claude/claudeTranscript";
import { setAsideWordsOnWork } from "@core/homeMove/outsideWordsSetAside";
import { homeSetAsideWords } from "@core/homeMove/outsideWordsSetAsideHome";
import { OutsideReads } from "@core/integrations";
import { startHomeSavedOutsideData } from "@core/integrations/homeSavedOutsideData";
import { appPathsFor } from "@core/paths";
import type { TaskService } from "@core/tasks/taskService";
import type { DeviceView } from "@shared/devices";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { scratchDir } from "./scratchDirs";

/**
 * The pass over words from outside as the app composes it
 * (`startHomeSavedOutsideData`), over made-up folders and a clock a test
 * moves: a home and the computers that run work for it, each answering
 * `inf:computer:set-aside-words` with its own work run's answer.
 */

export function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** Google's words between their marks, as an agent is handed them. */
export const fenced = (words: string, at: number) =>
  fencedAnswer(words, { label: GOOGLE_DATA_FENCE, value: "0123456789abcdef", at });

/** A computer that runs work for the home, with its work run's answer and its Claude client's own folder. */
export function computer(id: string) {
  const root = scratchDir("infinitary-set-aside-computer-");
  const homeData = join(root, "userData");
  mkdirSync(join(homeData, "work"), { recursive: true });
  const at = {
    id,
    homeData,
    terminal: join(root, ".claude"),
    /** The session open there for each task. */
    open: new Map<string, string>(),
    /** What happens there as a pass turns to the client's files. */
    whileRead: () => {},
    inReach: true,
    changes: ["set-aside-words", "left-claude-words"],
    asked: 0,
  };
  const answer = setAsideWordsOnWork(join(homeData, "work"), () => {}, {
    terminalFolder: () => {
      at.whileRead();
      return at.terminal;
    },
    openHere: (task) => {
      const session = at.open.get(task);
      return session ? [session] : [];
    },
  });
  return Object.assign(at, { answer });
}

export type WorkComputer = ReturnType<typeof computer>;

export function homeOf(tasks: TaskService, now: number, computers: readonly WorkComputer[] = []) {
  const root = scratchDir("infinitary-set-aside-home-");
  const paths = appPathsFor(join(root, "userData"));
  const terminal = join(root, ".claude");
  const clock = { now };
  const outsideReads = new OutsideReads(paths.integrationsDir);
  let tick: () => unknown = () => {};
  const at = (id: string) => computers.find((each) => each.id === id);
  const start = () =>
    startHomeSavedOutsideData({
      paths,
      outsideReads,
      tasks,
      integrations: {
        kept: () => [{ label: GOOGLE_DATA_FENCE, ...GOOGLE_DATA_KEPT }],
        legacyCalls: () => [],
      },
      claudeLoginFolders: () => claudeSessionFolders(terminal),
      settings: { getFirstmateClaudeSession: () => null, getFirstmateSessionFile: () => null },
      firstmate: {
        conversationBusy: () => false,
        releaseConversation: async () => true,
        conversationHeld: () => false,
      },
      supervisor: {
        sessions: {
          conversationBusy: () => false,
          releaseConversation: async () => true,
          conversationHeld: () => false,
        },
      },
      // A task's conversation on the computer it runs on has its own pass (`placedOutside.test.ts`).
      placed: {
        deleteOutside: async (record: { deviceId?: string | null }) =>
          at(record.deviceId ?? "") ? "unchanged" : "gone",
      },
      setAside: homeSetAsideWords(
        paths.userData,
        {
          inReach: (id) => at(id)?.inReach ?? false,
          version: (id) => ({ contract: "1.0.0", takesWork: true, changes: at(id)?.changes }),
          ask: async (id, _channel, args) => {
            const asked = at(id);
            if (!asked) throw new Error("No such computer.");
            asked.asked += 1;
            return asked.answer(args);
          },
        },
        {
          list: () =>
            computers.map(
              ({ id }): Pick<DeviceView, "id" | "kind" | "name"> => ({
                id,
                kind: "work",
                name: id,
              }),
            ),
        },
        () => clock.now,
        { terminalFolder: () => terminal },
        tasks,
      ),
      scheduleStore: { rewriteRuns: () => 0 },
      inbox: { rewritePending: () => 0 },
      panelOutside: { sweep: () => 0, deleteAll: () => 0 },
      ticker: {
        now: () => clock.now,
        register: (_name: string, _every: number, run: () => unknown) => {
          tick = run;
        },
      },
    } as unknown as Parameters<typeof startHomeSavedOutsideData>[0]);
  const saved = start();
  return {
    homeData: paths.userData,
    terminal,
    clock,
    outsideReads,
    saved,
    /** The app quit and started again. */
    restart: start,
    /** The minute's pass, to its end. */
    tick: async () => void (await tick()),
  };
}
