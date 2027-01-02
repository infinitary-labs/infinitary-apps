import { test } from "@playwright/test";
import { runStepInInstalledApp } from "./stepInCard";
import { ownProcess, terminalOutlivesInstalledApp } from "./throughUpdate";

/**
 * The person's own shell and a step's command in the installed app's own terminal (docs/terminals.md,
 * "The installed app"): on each Linux package's system beside its other
 * check, and in the packaged Mac app, whose signed helper starts the shell.
 * The Windows installer's journey runs the same.
 */
test("the installed app opens the person's own shell and runs a step's command in its card, and its quit ends the command", async () => {
  test.setTimeout(3 * 60_000);
  await runStepInInstalledApp(async (app) => {
    process.kill(ownProcess(app), "SIGTERM");
  });
});

/** Windows' own is its update check, which runs the installer (tests/windows/windows-update.spec.ts). */
test("a command in a terminal runs on while the installed app is replaced and starts again", async () => {
  test.setTimeout(4 * 60_000);
  await terminalOutlivesInstalledApp();
});
