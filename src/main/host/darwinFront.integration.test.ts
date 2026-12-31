import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { bringArguments, darwinFront } from "./darwinFront";

// The native calls and the script answer as AppKit does. Which app is in
// front is the person's, so the checks only read it, and ask for this
// process, which is no app, so nothing moves.
describe.skipIf(process.platform !== "darwin")("the app in front on a Mac", () => {
  it("reads a running process, or none", () => {
    const front = darwinFront({
      subscribeWorkspaceNotification: () => 1,
      unsubscribeWorkspaceNotification: () => undefined,
    });
    if (!front) throw new Error("AppKit did not load.");
    const pid = front.pid();
    // EPERM is a running process of another user's, as the login window is.
    if (pid !== undefined) expect(() => process.kill(pid, 0)).not.toThrow(/ESRCH/);
  });

  it("reads every ask for a process that is no app, and ends with its input", () => {
    const ended = spawnSync("/usr/bin/osascript", bringArguments(), {
      input: `${process.pid}\n${process.pid}\n`,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(ended).toMatchObject({ status: 0, stderr: "" });
  });
});
