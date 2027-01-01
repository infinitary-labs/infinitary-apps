/**
 * The real gateway over the home's own forge wiring (`startHomeForges`), for a
 * write through a connection into a repository other than the task's project
 * (docs/forge.md, "Merges and the default branch use the merge card"). Only the
 * host is a stand-in.
 */
import type { HostCapabilities } from "@core/host";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { GithubGatewayService } from "../orchestrator/githubGateway";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import type { GithubWriteInput } from "./api";
import { MERGE_WRITE_REFUSAL } from "./apiWriteGuard";
import { startHomeForges } from "./homeForges";

fakeCrewTimersEachTest();

const HOST = "github.example.com";
const API = "https://api.github.test";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// The steps of the report this fixes (issue 2668): in a repository that is not the task's
// project, create a branch, commit a file to it and delete it.
it("sends a side branch's writes into another repository, and none to its default branch", async () => {
  const sent: string[] = [];
  vi.stubEnv("INFINITARY_GITHUB_ENTERPRISE_API_URL", API);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).slice(API.length).split("?")[0] ?? "";
      const method = init?.method ?? "GET";
      if (path === "/user") return Response.json({ login: "octo", id: 1 });
      if (method === "DELETE") {
        sent.push(`${method} ${path}`);
        return new Response(null, { status: 204 });
      }
      if (method !== "GET") {
        sent.push(`${method} ${path}`);
        return Response.json({}, { status: 201 });
      }
      if (path === "/repos/octo/gauge") return Response.json({ default_branch: "main" });
      if (path === "/repos/octo/gauge/commits") return Response.json([{ sha: "a".repeat(40) }]);
      return Response.json({ message: "Not Found" }, { status: 404 });
    }),
  );
  const ctx = setup(fakeCrewmate());
  const forges = startHomeForges({
    host: {
      app: { packaged: false, appDir: ctx.paths.fleetDir, resourcesDir: ctx.paths.fleetDir },
    } as unknown as Pick<HostCapabilities, "app">,
    paths: ctx.paths,
    repos: ctx.repos,
    push: () => {},
  });
  seedProject(ctx.db, {
    id: "repo-1",
    name: "meter",
    path: ctx.paths.fleetDir,
    origin: `https://${HOST}/octo/meter.git`,
    addedAt: 1,
  });
  expect(
    await forges.signIns.signInWithKey({
      kind: "github",
      address: HOST,
      key: "ghp_disposable_first_key_0001",
    }),
  ).toMatchObject({ ok: true });
  seedTask(ctx.tasks, {
    id: "task-1",
    title: "Start the gauge notes",
    status: "idle",
    repoId: "repo-1",
    branch: "fm/task-1",
    worktreeDir: ctx.paths.fleetDir,
  });
  const gateway = new GithubGatewayService({
    tasks: ctx.tasks,
    repos: ctx.repos,
    forgeFor: forges.forgeFor,
    accountForge: forges.accountForge,
    readChecks: async () => "",
    now: Date.now,
    sleep: async () => {},
  });
  const write = (method: GithubWriteInput["method"], path: string, body?: object) =>
    gateway
      .write(
        "task-1",
        {
          method,
          path: `/repos/octo/gauge/${path}`,
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        { host: HOST },
        true,
      )
      .then(String, String);
  const file = { message: "docs: add notes", content: Buffer.from("# gauge\n").toString("base64") };
  const branchAt = (name: string) => ({ ref: `refs/heads/${name}`, sha: "a".repeat(40) });

  await write("POST", "git/refs", branchAt("notes"));
  await write("PUT", "contents/notes.md", { ...file, branch: "notes" });
  await write("DELETE", "git/refs/heads/notes");
  for (const answer of [
    await write("POST", "git/refs", branchAt("main")),
    await write("PUT", "contents/notes.md", file),
    await write("PUT", "contents/notes.md", { ...file, branch: "main" }),
    await write("DELETE", "git/refs/heads/main"),
  ])
    expect(answer).toContain(MERGE_WRITE_REFUSAL);
  expect(sent).toEqual([
    "POST /repos/octo/gauge/git/refs",
    "PUT /repos/octo/gauge/contents/notes.md",
    "DELETE /repos/octo/gauge/git/refs/heads/notes",
  ]);
});
