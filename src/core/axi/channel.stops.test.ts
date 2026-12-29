import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BIN_DIR, channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { killIfRunning } from "../../../tests/helpers/finishedCommands";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ShellGroups } from "../placed/shellGroups";
import { forkChildProcess } from "../sql/forkChildProcess";
import { taskStopsCommand } from "../tasks/taskStops";
import { AxiChannel, type TaskShell } from "./channel";

const fixture = channelFixture(bundleAxiProcess);
const { channels } = fixture;

/**
 * The rule this change proposes on the issue about leftovers (#2830): a program
 * a command leaves running lasts through the let-go when that same command
 * registered its stop. Each command runs the way a Claude crewmate's client
 * runs it: a shell leading a process group of its own runs the crew shell
 * program, which names that group to the app before the command runs.
 */
describe.skipIf(process.platform === "win32")("a stops add from a crewmate's command", () => {
  /** Runs `command` as the client does; it prints the number of the program it leaves running. */
  function asTheClient(
    granted: TaskShell,
    command: string,
  ): Promise<{ group: number; left: number }> {
    return new Promise((done, fail) => {
      const child = spawn(
        "/bin/sh",
        ["-c", '"$0" "$1"', join(BIN_DIR, "infinitary-crew-shell"), command],
        {
          detached: true,
          env: {
            PATH: [...granted.path, process.env.PATH ?? ""].join(":"),
            HOME: process.env.HOME,
            CLAUDE_CODE_SHELL: "/bin/sh",
            ...granted.env,
          },
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.on("error", fail);
      child.on("exit", () =>
        done({ group: child.pid as number, left: Number(stdout.trim().split("\n").pop()) }),
      );
    });
  }

  it("marks the command group a stops add came from until its stop is dropped, unless the add was refused", async () => {
    const groups = new ShellGroups();
    const channel = await AxiChannel.open({
      spawner: forkChildProcess(fixture.entry),
      binDir: BIN_DIR,
      version: "9.9.9-test",
      keysDir: join(scratchDir("infinitary-axi-channel-"), "task-channel"),
      shellGroups: groups,
    });
    channels.push(channel);
    const granted = channel.grant("task-a", {
      stops: taskStopsCommand(scratchDir("infinitary-axi-stops-"), Date.now),
    });
    const left: number[] = [];
    try {
      const kept = await asTheClient(
        granted,
        `sleep 6021 >/dev/null 2>&1 & infinitary-stops-axi add --label 'the docs preview' "kill $!" >/dev/null; echo $!`,
      );
      left.push(kept.left);
      // taskStops refuses a label past 120 characters, after the command reached the app.
      const refused = await asTheClient(
        granted,
        `sleep 6022 >/dev/null 2>&1 & infinitary-stops-axi add --label '${"a".repeat(121)}' "kill $!" >/dev/null; echo $!`,
      );
      left.push(refused.left);

      expect(groups.of(kept.group)).toEqual({
        owner: "task-a",
        shellEnded: false,
        started: expect.any(String),
        stops: ["s1"],
      });
      expect(groups.of(refused.group)).toEqual({
        owner: "task-a",
        shellEnded: false,
        started: expect.any(String),
      });

      await asTheClient(granted, "infinitary-stops-axi drop s1 >/dev/null");
      expect(groups.of(kept.group)).toEqual({
        owner: "task-a",
        shellEnded: false,
        started: expect.any(String),
      });
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  });
});
