import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appPathsFor, crewmateSessionsDir } from "../../../src/core/paths";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { seedCrewTranscript } from "../../e2e/transcriptFixtures";
import {
  CREWMATE_STATS_TASK,
  CREWMATE_STATS_UNKNOWN_WINDOW_TASK,
} from "../../fixtures/crewmateTabStats";
import type { HomeRead } from "../browserFreshHome";

const PROVIDER = "omlx-u5s";
const MODEL = "DeepSeek-V4.1-Flash-1214-oQ4e-mtp";
const SESSION = "5b0d8c2e-1f3a-4c6b-9e7d-2a4f6c8e0b1d";
const UNKNOWN_SESSION = "7c2e4a6b-8d1f-4e3a-9b5c-6f0d2a4e8c1b";
const TITLE = "Add a Theme toggle to Settings";

export const asked: HomeRead[] = [
  ["inf:tasks:detail", [CREWMATE_STATS_TASK]],
  ["inf:tasks:crewmate", [CREWMATE_STATS_TASK]],
  ["inf:tasks:crewmate:live", [CREWMATE_STATS_TASK]],
  ["inf:tasks:detail", [CREWMATE_STATS_UNKNOWN_WINDOW_TASK]],
  ["inf:tasks:crewmate", [CREWMATE_STATS_UNKNOWN_WINDOW_TASK]],
  ["inf:tasks:crewmate:live", [CREWMATE_STATS_UNKNOWN_WINDOW_TASK]],
];

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 30, 17, minutes)).toISOString();

function entries(session: string, provider: string, model: string, durationMs?: number): unknown[] {
  return [
    { type: "session", version: 3, id: session, timestamp: at(0), cwd: "/work/theme-toggle" },
    {
      type: "message",
      id: "u0",
      timestamp: at(1),
      message: {
        role: "user",
        content:
          "Goal: add a Theme toggle to Settings, Appearance, so a person can switch Light and Dark.",
      },
    },
    {
      type: "message",
      id: "a1",
      timestamp: at(2),
      message: {
        role: "assistant",
        provider,
        model,
        content: [
          {
            type: "text",
            text: "The toggle is in. Tell me if the Settings page needs anything else.",
          },
        ],
        usage: {
          input: 12000,
          output: 500,
          cacheRead: 130000,
          cacheWrite: 0,
          totalTokens: 142500,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        ...(durationMs === undefined ? {} : { durationMs }),
        stopReason: "stop",
      },
    },
  ];
}

/** Two idle tasks whose sessions recorded usage: one on a configured model, one on a model with no window. */
export default function seed(userDataDir: string): void {
  const paths = appPathsFor(userDataDir);
  mkdirSync(paths.authDir, { recursive: true });
  writeFileSync(
    paths.modelsPath,
    JSON.stringify({
      providers: {
        [PROVIDER]: {
          name: "oMLX",
          baseUrl: "http://127.0.0.1:9/v1",
          api: "openai-completions",
          apiKey: "test-key",
          models: [
            {
              id: MODEL,
              name: "oMLX u5s vision model",
              input: ["text", "image"],
              contextWindow: 262144,
              maxTokens: 16384,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, {
      id: CREWMATE_STATS_TASK,
      title: TITLE,
      status: "idle",
      worktreeDir: "/work/theme-toggle",
      sessionFile: join(crewmateSessionsDir(paths, CREWMATE_STATS_TASK), `${SESSION}.jsonl`),
      model: { provider: PROVIDER, id: MODEL },
    });
    seedTask(tasks, {
      id: CREWMATE_STATS_UNKNOWN_WINDOW_TASK,
      title: "Check the Settings page",
      status: "idle",
      worktreeDir: "/work/theme-toggle",
      sessionFile: join(
        crewmateSessionsDir(paths, CREWMATE_STATS_UNKNOWN_WINDOW_TASK),
        `${UNKNOWN_SESSION}.jsonl`,
      ),
    });
  } finally {
    db.close();
  }
  seedCrewTranscript(userDataDir, CREWMATE_STATS_TASK, `${SESSION}.jsonl`, [
    ...entries(SESSION, PROVIDER, MODEL, 10000),
  ]);
  seedCrewTranscript(userDataDir, CREWMATE_STATS_UNKNOWN_WINDOW_TASK, `${UNKNOWN_SESSION}.jsonl`, [
    ...entries(UNKNOWN_SESSION, "local-model", "unlisted-model"),
  ]);
}
