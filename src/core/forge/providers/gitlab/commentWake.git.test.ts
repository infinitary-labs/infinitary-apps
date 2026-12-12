import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { setup, WRITER } from "../../../../../tests/helpers/gitlabCommentWake";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The task's intent (the captain's "i get the feeling that gh is fully
// integrated but that glab is not", filed as: wake the crewmate on new merge
// request comments): a batch's merge request note goes to the change whose
// commit touches the file it is on, read from the project's own copy.

/** Git in a scratch copy that reads none of the person's signing or hook settings. */
function gitIn(dir: string) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        ...args,
      ],
      { cwd: dir, env, encoding: "utf8" },
    ).trim();
}

describe("comments on a GitLab batch merge request", () => {
  it("routes a note to the change whose commit touches its file, a note on a renamed file's old side by the old name, and leaves the app's continuation note", async () => {
    const h = setup();
    const git = gitIn(h.dir);
    git("init", "-q", "-b", "main");
    mkdirSync(join(h.dir, "src"), { recursive: true });
    writeFileSync(join(h.dir, "src/old name.ts"), "line\n".repeat(20));
    writeFileSync(join(h.dir, "base.txt"), "base");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("mv", "src/old name.ts", "src/new.ts");
    writeFileSync(join(h.dir, " lead.ts"), "x");
    git("add", "-A");
    git("commit", "-q", "-m", "rename");
    const first = git("rev-parse", "HEAD");
    writeFileSync(join(h.dir, "docs.md"), "b");
    git("add", "-A");
    git("commit", "-q", "-m", "docs");
    const second = git("rev-parse", "HEAD");
    h.discussions.push(
      {
        id: "d1",
        notes: [
          {
            id: 601,
            body: "Old-side note",
            author: { id: WRITER, username: "maintainer" },
            position: {
              old_path: "src/old name.ts",
              new_path: "src/new.ts",
              old_line: 3,
              new_line: null,
            },
          },
        ],
      },
      {
        id: "d3",
        notes: [
          {
            id: 603,
            body: "A file whose name starts with a space",
            author: { id: WRITER, username: "maintainer" },
            position: { old_path: " lead.ts", new_path: " lead.ts", old_line: null, new_line: 1 },
          },
        ],
      },
      {
        id: "d2",
        notes: [
          {
            id: 602,
            body: "<!-- infinitary-batch-stories -->\nMore",
            author: { id: 11, username: "me" },
          },
        ],
      },
    );
    const member = (taskId: string, commit: string) => ({
      taskId,
      branch: `inf/${taskId}`,
      head: commit,
      title: taskId,
      body: "",
      at: 1,
      commit,
    });
    const open = {
      branch: "infinitary-batch/ab12",
      head: second,
      base: "b0",
      number: 4,
      members: [member("invite", first), member("docs", second)],
      since: 1,
    };
    const pull = await h.forge.pull?.(4);
    await h.delivery().comments.readBatch({
      repo: { id: "project", path: h.dir } as never,
      open,
      pull: pull as never,
      forge: h.forge,
    });
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[601, 603]]);
    expect(h.wakes("invite")[0]?.comments[0]).toMatchObject({ path: "src/old name.ts", line: 3 });
    expect(h.wakes("docs")).toEqual([]);
  });
});
