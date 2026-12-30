import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fixture } from "../../../../../tests/helpers/githubGatewayHarness";
import type { GithubWriteInput } from "../../api";
import { MERGE_WRITE_REFUSAL } from "../../apiWriteGuard";

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const README = {
  message: "docs: add README",
  content: Buffer.from("# notes\n").toString("base64"),
};

/** A task writing through the GitHub connection, the captain's yes given. */
async function connection(task = "task-2", options?: Parameters<typeof fixture>[0]) {
  const f = await fixture(options);
  const write = (
    method: GithubWriteInput["method"],
    path: string,
    body: object,
    through: "account" | undefined = "account",
  ) =>
    f.service
      .write(task, { method, path, body: JSON.stringify(body) }, through, through !== undefined)
      .then(String, String);
  const sent = () =>
    f.seen.flatMap((request) =>
      request.method === "GET" ? [] : [`${request.method} ${request.path}`],
    );
  return { write, sent };
}

// A new repository's first commit is made after the captain's yes to the write,
// without opening later default-branch writes (docs/forge.md, "Merges and the
// default branch use the merge card").
describe("a connection's write into another repository", () => {
  it.each([
    ["a task with no project", "task-2"],
    ["a task in another project", "task-1"],
  ])(
    "adds the first file of a repository with no commit for %s, and no later one to its default branch",
    async (_, task) => {
      const f = await connection(task);
      await f.write("PUT", "/repos/octo/notes/contents/README.md", README);
      expect(await f.write("PUT", "/repos/octo/notes/contents/PRD.md", README)).toContain(
        MERGE_WRITE_REFUSAL,
      );
      expect(
        await f.write("PUT", "/repos/octo/notes/contents/PRD.md", { ...README, branch: "main" }),
      ).toContain(MERGE_WRITE_REFUSAL);
      await f.write("PUT", "/repos/octo/notes/contents/PRD.md", { ...README, branch: "draft" });
      expect(f.sent()).toEqual([
        "PUT /repos/octo/notes/contents/README.md",
        "PUT /repos/octo/notes/contents/PRD.md",
      ]);
    },
  );

  // A task's write to its own project goes with no yes, and a commit made on the host shares no
  // history with the one the app gives an empty clone (docs/fleet.md, "A new project's first commit").
  it("refuses a first file to the task's own empty project, however the write names it", async () => {
    const f = await connection("task-1", { project: "notes" });
    const file = "/repos/octo/notes/contents/README.md";
    // The project's own sign-in, the connection, and the connection by the repository's id.
    for (const answer of [
      await f.write("PUT", file, README, undefined),
      await f.write("PUT", file, README),
      await f.write("PUT", "/repositories/7/contents/README.md", README),
    ])
      expect(answer).toContain(MERGE_WRITE_REFUSAL);
    expect(f.sent()).toEqual([]);
  });

  // GitHub's Git database guide: a 409 means empty or unavailable, such as a repository still
  // being created, and only the empty one holds nothing to move.
  it("refuses a default-branch file on a 409 that does not say the repository is empty", async () => {
    const f = await connection("task-2", { notesRefusal: "Conflict" });
    expect(await f.write("PUT", "/repos/octo/notes/contents/README.md", README)).toContain(
      MERGE_WRITE_REFUSAL,
    );
    expect(f.sent()).toEqual([]);
  });

  it("passes only an added file while the repository has no commit", async () => {
    const f = await connection();
    const moved = await f.write("POST", "/repos/octo/notes/git/refs", {
      ref: "refs/heads/main",
      sha: "a".repeat(40),
    });
    expect(moved).toContain(MERGE_WRITE_REFUSAL);
    expect(f.sent()).toEqual([]);
  });

  it("refuses a default-branch file while the host does not say the repository is empty", async () => {
    const f = await connection();
    // The stand-in answers 404 for this repository's commits.
    expect(await f.write("PUT", "/repos/octo/meter/contents/PRD.md", README)).toContain(
      MERGE_WRITE_REFUSAL,
    );
    expect(f.sent()).toEqual([]);
  });
});
