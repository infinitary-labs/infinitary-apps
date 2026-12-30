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

/** A task with no project writing through the GitHub connection, the captain's yes given. */
async function connection() {
  const f = await fixture();
  const write = (method: GithubWriteInput["method"], path: string, body: object) =>
    f.service
      .write("task-2", { method, path, body: JSON.stringify(body) }, "account", true)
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
  it("adds the first file of a repository with no commit, and no later one to its default branch", async () => {
    const f = await connection();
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
