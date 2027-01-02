import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TaskFeedback } from "../feedback/feedbackCommand";
import type { ShareAnswer, TaskShare } from "../listings/shareCommand";
import { SHELL_CAP_ENV } from "./channel";

/**
 * A bug the share journey showed on a slow runner: an answer past the
 * shell's limit is kept for the task's next command, and the share command
 * dropped it there and said to run the same command again, so a draft that
 * is always slow could never be read. Through the real launcher, channel and
 * command process; the share behind them answers when the test says.
 */
const { openChannel } = channelFixture(bundleAxiProcess);
const LIMIT = { [SHELL_CAP_ENV]: "1500" };

it("hands a slow draft's answer to the next share command once, and says that command was not run", async () => {
  const kept = deferred<ShareAnswer>();
  const draft = vi
    .fn<TaskShare["draft"]>()
    .mockReturnValueOnce(kept.promise)
    .mockResolvedValue({ data: { ask: "wa6b5a4c3d2e1f" } });
  const share = { draft } as unknown as TaskShare;
  const granted = (await openChannel()).grant("task-a", { share });
  const run = (...args: string[]) => shell(granted, args, LIMIT, "infinitary-share-axi");
  const drafting = ["draft", "--folder", "/x/clock", "--name", "Tokyo", "--license", "MIT"];
  const again = () => run(...drafting, "--description", "Shows the time in Tokyo.");

  const slow = await again();
  expect(slow.exitCode).toBe(0);
  expect(decode(slow.stdout)).toMatchObject({ running: "draft" });

  const early = await run("status");
  expect(early.exitCode).toBe(1);
  expect(decode(early.stdout)).toMatchObject({ code: "BUSY" });

  // The copy was edited meanwhile: this second draft reads the first one's answer.
  kept.resolve({ data: { ask: "wa1f2e3d4c5b6a" } });
  const read = await again();
  expect(read.exitCode).toBe(0);
  expect(read.stdout).toContain("Your earlier draft finished, so this command was not run");
  expect(read.stdout).toContain("ask: wa1f2e3d4c5b6a");
  expect(draft).toHaveBeenCalledTimes(1);

  expect(decode((await again()).stdout)).toMatchObject({ ask: "wa6b5a4c3d2e1f" });
  expect(draft).toHaveBeenCalledTimes(2);
});

it("tells a task whose status is slow to run status, and never not to", async () => {
  const kept = deferred<ShareAnswer>();
  const share = { status: () => kept.promise } as unknown as TaskShare;
  const granted = (await openChannel()).grant("task-a", { share });
  const status = () => shell(granted, ["status"], LIMIT, "infinitary-share-axi");

  expect(decode((await status()).stdout)).toMatchObject({
    running: "status",
    help: ["Run `infinitary-share-axi status` to read its answer once it finishes"],
  });
  kept.resolve({ data: { state: "listed" } });
  expect(decode((await status()).stdout)).toMatchObject({ state: "listed" });
});

// Intent: issue #4068 - a file another task may have written is never published as this task's own.
it("drafts a share and a feedback report from the task's own folders alone", async () => {
  const own = scratchDir("infinitary-publish-own-");
  const shared = scratchDir("infinitary-publish-shared-");
  for (const folder of [own, shared]) writeFileSync(join(folder, "body.md"), "What happened.");
  const share = { draft: vi.fn(async () => ({ data: { ask: "a" } })) };
  const feedback = { draft: vi.fn(async () => ({ data: { ask: "b" } })) };
  const channel = await openChannel();
  channel.grant("task-a", {
    share: share as unknown as TaskShare,
    feedback: feedback as unknown as TaskFeedback,
  });
  const granted = channel.grantAppTools("task-a", [], undefined, [own]);
  const publish = {
    share: (folder: string) =>
      shell(
        granted,
        ["draft", "--folder", folder, "--name", "Tokyo", "--license", "MIT"].concat([
          "--description",
          "Shows the time in Tokyo.",
        ]),
        {},
        "infinitary-share-axi",
      ),
    feedback: (folder: string) =>
      shell(
        granted,
        ["draft", "--kind", "bug", "--title", "It stops"].concat([
          "--body-file",
          join(folder, "body.md"),
        ]),
        {},
        "infinitary-feedback-axi",
      ),
  };
  mkdirSync(join(own, "clock"));
  for (const [run, drafted, mine] of [
    [publish.share, share.draft, join(own, "clock")],
    [publish.feedback, feedback.draft, own],
  ] as const) {
    const refused = await run(shared);
    expect(refused.stdout).toContain("outside this task's own folders and working copy");
    expect(refused.exitCode).toBe(1);
    expect(drafted).not.toHaveBeenCalled();
    expect((await run(mine)).exitCode).toBe(0);
    expect(drafted).toHaveBeenCalledTimes(1);
  }
});
