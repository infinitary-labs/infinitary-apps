import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { seedAccountRegistry, seedAccountRoot } from "../../tests/e2e/accountFixtures";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { createAppTools } from "./pi/appTools";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

test("INF-8793: only opted-in limited accounts gain access to the newly created project", async () => {
  const home = scratchDir("infinitary-project-account-choices-");
  seedAccountRoot(home);
  const identities = [
    ["acct_studio", "Studio"],
    ["acct_client", "Client"],
    ["acct_personal", "Personal"],
  ] as const;
  const accounts = identities.map(([id]) => id);
  const [[a], [b], [unrestricted]] = identities;
  seedAccountRegistry(
    home,
    identities.map(([id, label], index) => ({
      id,
      providerId: "anthropic-claude",
      kind: "subscription_oauth",
      label,
      enabled: true,
      createdAt: index + 1,
    })),
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("CFFIXED_USER_HOME", home);
  vi.stubEnv("INFINITARY_CLAUDE_CLI", "/nonexistent-test-claude");
  vi.stubEnv("PI_OFFLINE", "1");
  const core = await startCore(fakeHost(home).host);
  try {
    const add = async (name: string, choices: (typeof accounts)[number][] = []) => {
      const result = await core.dispatch("inf:repos:setup", [
        { kind: "init", name },
        choices.map((accountId) => ({ accountId })),
      ]);
      const project = core.services.repos.projectOf(result.repo.id);
      if (!project) throw new Error("Missing project");
      return { result, project };
    };
    const { project: studioProject, result: studioSetup } = await add("studio-site");
    const studio = studioProject.id;
    const client = (await add("client-site")).project.id;
    await core.dispatch("inf:accounts:use-on", [a, [studio]]);
    await core.dispatch("inf:accounts:use-on", [b, [client]]);
    const listed = async (id: string) =>
      (await core.dispatch("inf:accounts:list", [])).find((row) => row.id === id)?.useOn;
    const expectedA = [studio];
    const expectedB = [client];
    for (const [name, allowA, allowB] of [
      ["launch-page", false, false],
      ["studio-press-kit", true, false],
      ["client-press-kit", false, true],
      ["shared-press-kit", true, true],
    ] as const) {
      const { project, result } = await add(name, [
        ...(allowA ? [a] : []),
        ...(allowB ? [b] : []),
        unrestricted,
      ]);
      expect(result.created).toBe(true);
      expect(result.accountAccessFailed).toBeUndefined();
      if (allowA) expectedA.push(project.id);
      if (allowB) expectedB.push(project.id);
      expect(await listed(a)).toEqual(expectedA);
      expect(await listed(b)).toEqual(expectedB);
      expect(await listed(unrestricted)).toBeUndefined();
    }
    const existing = await core.dispatch("inf:repos:setup", [
      { kind: "adopt", path: studioSetup.repo.path },
      [{ accountId: b }],
    ]);
    expect(existing.created).toBe(false);
    expect(await listed(a)).toEqual(expectedA);
    expect(await listed(b)).toEqual(expectedB);
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
  }
}, 60_000);

/**
 * A project's Account through the real dispatcher (`project-account.md`): the
 * choice is saved and read back by the board, and a new project in a folder
 * of a project that fixed an account is saved only once the person chose its
 * account.
 */
/** A folder with a repository of its own, which the unit cohort may not make by running git. */
function nestedRepository(path: string) {
  mkdirSync(join(path, ".git", "objects"), { recursive: true });
  mkdirSync(join(path, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(path, ".git", "HEAD"), "ref: refs/heads/main\n");
}

test("a fixed account is saved, and a new project in its folder is saved only with the account chosen for it", async () => {
  const home = scratchDir("infinitary-project-account-");
  seedAccountRoot(home);
  seedAccountRegistry(
    home,
    [
      ["acct_a", "Work"],
      ["acct_b", "Studio"],
    ].map(([id, label], index) => ({
      id: id as string,
      providerId: "anthropic-claude",
      kind: "subscription_oauth",
      label: label as string,
      enabled: true,
      createdAt: index + 1,
    })),
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("CFFIXED_USER_HOME", home);
  vi.stubEnv("INFINITARY_CLAUDE_CLI", "/nonexistent-test-claude");
  vi.stubEnv("PI_OFFLINE", "1");
  const core = await startCore(fakeHost(home).host);
  try {
    const workspace = scratchDir("infinitary-project-account-folders-");
    mkdirSync(workspace, { recursive: true });
    const parent = await core.dispatch("inf:repos:setup", [{ kind: "adopt", path: workspace }]);
    const parentId = core.services.repos.projectOf(parent.repo.id)?.id ?? "";
    const listed = async (id: string) =>
      (await core.dispatch("inf:projects:list", [])).find((row) => row.id === id)?.account;

    await expect(core.dispatch("inf:projects:account", [parentId, "acct_b"])).resolves.toEqual({
      id: parentId,
      account: "acct_b",
      was: null,
    });
    expect(await listed(parentId)).toBe("acct_b");

    // A folder of the project asks which account the new project uses, and nothing is saved before the answer.
    const inside = join(parent.repo.path, "dome");
    nestedRepository(inside);
    const spec = { kind: "adopt" as const, path: inside };
    const projectsBefore = core.services.repos.list().length;
    await expect(core.dispatch("inf:projects:account-offer", [spec])).resolves.toEqual({
      proposed: { key: "acct_b", name: "Claude Studio", serves: true },
      accounts: [
        { key: "acct_a", name: "Claude Work" },
        { key: "acct_b", name: "Claude Studio" },
      ],
    });
    await expect(core.dispatch("inf:repos:setup", [spec])).rejects.toThrow(
      "This folder is inside a project that uses only Claude Studio. Choose the account the new project uses before it is added.",
    );
    expect(core.services.repos.list()).toHaveLength(projectsBefore);

    // The confirmed account is fixed on the saved project, which then shows it on its page.
    const taken = await core.dispatch("inf:repos:setup", [{ ...spec, projectAccount: "acct_b" }]);
    expect(taken.created).toBe(true);
    expect(taken.accountNote).toBeUndefined();
    expect(await listed(core.services.repos.projectOf(taken.repo.id)?.id ?? "")).toBe("acct_b");

    // Another account of the person's own choice replaces the holder's.
    const other = join(parent.repo.path, "orchard");
    nestedRepository(other);
    const overridden = await core.dispatch("inf:repos:setup", [
      { kind: "adopt", path: other, projectAccount: "acct_a" },
    ]);
    expect(await listed(core.services.repos.projectOf(overridden.repo.id)?.id ?? "")).toBe(
      "acct_a",
    );

    // An account whose Use on leaves the next project out is not offered as the holder's, and nothing is saved without an answer.
    await core.dispatch("inf:accounts:use-on", ["acct_b", [parentId]]);
    const left = join(parent.repo.path, "garden");
    nestedRepository(left);
    const leftSpec = { kind: "adopt" as const, path: left };
    await expect(core.dispatch("inf:projects:account-offer", [leftSpec])).resolves.toEqual({
      proposed: { key: "acct_b", name: "Claude Studio", serves: false },
      accounts: [{ key: "acct_a", name: "Claude Work" }],
    });
    const savedBefore = core.services.repos.list().length;
    await expect(core.dispatch("inf:repos:setup", [leftSpec])).rejects.toThrow(
      "leaves out a new project",
    );
    await expect(
      core.dispatch("inf:repos:setup", [{ ...leftSpec, projectAccount: "acct_b" }]),
    ).rejects.toThrow("Claude Studio may not run this project's work. Choose one of: Claude Work.");
    expect(core.services.repos.list()).toHaveLength(savedBefore);

    // Any account is the person's answer too, and the project is saved on it.
    const anyAccount = await core.dispatch("inf:repos:setup", [
      { ...leftSpec, projectAccount: null },
    ]);
    expect(anyAccount.created).toBe(true);
    expect(
      await listed(core.services.repos.projectOf(anyAccount.repo.id)?.id ?? ""),
    ).toBeUndefined();

    // The first mate's project-account line goes through the same handler, and its refusal names what passes.
    const change = createAppTools({
      dispatch: core.dispatch,
      changeProject: async () => "",
      actor: () => ({ kind: "firstmate", wake: "other" }),
    }).find((tool) => tool.name === "app_change");
    if (!change) throw new Error("Missing app_change");
    await change.run({
      action: "project-account",
      value: { projectId: parentId, account: "acct_a" },
      evidence: "use only Claude Work on the observatory project",
    });
    expect(await listed(parentId)).toBe("acct_a");
    const gone = await change
      .run({
        action: "project-account",
        value: { projectId: parentId, account: "acct_gone" },
        evidence: "use acct_gone",
      })
      .then(
        (outcome) => JSON.stringify(outcome),
        (error: unknown) => String(error),
      );
    expect(gone).toContain("Choose one of: Claude Work");
    expect(await listed(parentId)).toBe("acct_a");
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
  }
}, 60_000);
