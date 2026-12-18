import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { appPathsFor, crewmateSessionsDir } from "../../src/core/paths";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { CREWMATE_WORDS } from "../../src/shared/crewTranscript";
import { CREWMATE_STATS_TASK } from "../fixtures/crewmateTabStats";
import { scratchDir } from "../helpers/scratchDirs";
import { crewmateView } from "./crewmateTab";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { expandDock, pressRow, taskKey } from "./rails";
import { showTabByKeys } from "./taskBrowser";
import { seedCrewTranscript } from "./transcriptFixtures";

const TASK_ID = CREWMATE_STATS_TASK;
const TITLE = "Add a Theme toggle to Settings";
const SESSION = "9d2c4b1e-6a8f-4c3d-9e2b-1f7a5c8d0e3f";
const PROVIDER = "omlx-u5s";
const MODEL = "DeepSeek-V4.1-Flash-1214-oQ4e-mtp";

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 30, 17, minutes)).toISOString();

function seeded(): { userDataDir: string; sessionPath: string } {
  const userDataDir = scratchDir("infinitary-crewmate-stats-");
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
  const sessionPath = join(crewmateSessionsDir(paths, TASK_ID), `${SESSION}.jsonl`);
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, {
      id: TASK_ID,
      title: TITLE,
      status: "idle",
      worktreeDir: "/work/theme-toggle",
      sessionFile: sessionPath,
      model: { provider: PROVIDER, id: MODEL },
    });
  } finally {
    db.close();
  }
  seedCrewTranscript(userDataDir, TASK_ID, `${SESSION}.jsonl`, [
    { type: "session", version: 3, id: SESSION, timestamp: at(0), cwd: "/work/theme-toggle" },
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
        provider: PROVIDER,
        model: MODEL,
        content: [
          {
            type: "text",
            text: "I'll read the Settings code first, then add the toggle beside the other switches.",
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
        durationMs: 10000,
        stopReason: "stop",
      },
    },
  ]);
  return { userDataDir, sessionPath };
}

test("the Crewmate status line shows the last request's speed and context fill as the session grows", async () => {
  const { userDataDir, sessionPath } = seeded();
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1280, height: 800 });
    const key = await taskKey(page, TITLE);
    await expandDock(page, "now");
    await pressRow(page, key);
    await showTabByKeys(page, "crewmate");
    const view = crewmateView(page, TASK_ID);
    await expect(view).toBeVisible();
    const status = view.locator("[data-crew-status]");
    await expect(status).toHaveAttribute("data-crew-status", "idle");
    await expect(view.locator("[data-crew-speed]")).toHaveText(CREWMATE_WORDS.speed("50"));
    await expect(view.locator("[data-crew-context]")).toHaveText(
      CREWMATE_WORDS.context("142.5k", "262.1k", "54"),
    );

    appendFileSync(
      sessionPath,
      `${[
        {
          type: "message",
          id: "u1",
          timestamp: at(3),
          message: { role: "user", content: "Keep the toggle reachable with Tab too" },
        },
        {
          type: "message",
          id: "a2",
          timestamp: at(4),
          message: {
            role: "assistant",
            provider: PROVIDER,
            model: MODEL,
            content: [
              {
                type: "text",
                text: "Adding the Tab stop as well, then checking the settings tests.",
              },
            ],
            usage: {
              input: 12000,
              output: 400,
              cacheRead: 134000,
              cacheWrite: 0,
              totalTokens: 146400,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            durationMs: 4000,
            stopReason: "stop",
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    await expect(view.locator("[data-crew-speed]")).toHaveText(CREWMATE_WORDS.speed("100"), {
      timeout: 15_000,
    });
    await expect(view.locator("[data-crew-context]")).toHaveText(
      CREWMATE_WORDS.context("146.4k", "262.1k", "56"),
      { timeout: 15_000 },
    );
  } finally {
    await launched.close();
  }
});
