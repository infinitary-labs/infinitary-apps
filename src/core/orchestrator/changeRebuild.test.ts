import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckedOut as CheckedOutReading } from "@shared/workCopies";
import { describe, expect, it, vi } from "vitest";
import { BatchHostForge } from "../../../tests/helpers/batchHost";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { HEAD, home, REPO, STORY } from "../../../tests/helpers/ownBatchChangeHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { ForgeError } from "../forge";
import { BATCH_OPEN_WORDS } from "./changePublication";
import { REBUILD_WORDS } from "./changeRebuild";

// Intent: INF-11899's approved part I, an app change: "When a builder rebuilds a task on a
// new branch, make that branch the task's change." On INF-10458 the rebuild moved to a new
// branch while the task's change stayed on the old one: the first mate's card read that
// branch's 12 failed checks as the task's, and the captain's wrap-up sent the builder into a
// rebase it did not need. Its tests: "after the move, check readings and the task row read
// the new branch; the old branch's failures no longer show as the task's".
//
// The change delivery is wired as the app wires it over a fresh database; the stand-in is
// GitHub, which holds both pushed branches and the checks at each version.

// One case reads real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const ID = "d71dc48d";
const OLD = "inf/managed-switch-stop-every-remote-connection-d71d";
const NEW = "inf/managed-remote-access-narrow-d71d";
const OLD_HEAD = "6cc2fd6a1b2c3d4e5f60718293a4b5c6d7e8f901";
/** The twelve checks that failed on the old branch's last push, as INF-10458's card read them. */
const OLD_FAILURES = Array.from({ length: 12 }, (_, index) => `journeys-linux-${index + 1}`);

/** GitHub holding both of the task's pushed branches, each at its own version. */
class TwoBranchForge extends BatchHostForge {
  constructor(readonly heads: Record<string, string>) {
    super(HEAD);
  }
  override async branchHead(branch: string): Promise<string> {
    this.calls.push(`branchHead ${branch}`);
    const head = this.heads[branch];
    if (!head) throw new ForgeError("refused", `No branch ${branch} where the project lives.`);
    return head;
  }
}

/** A project where both branches are pushed: the old one failing, the rebuilt one passing. */
function rebuilt(where: { dir?: string; checkedOut?: CheckedOutReading } = {}) {
  const forge = new TwoBranchForge({ [OLD]: OLD_HEAD, [NEW]: HEAD });
  forge.atHead[OLD_HEAD] = OLD_FAILURES.map((name) => ({ name, state: "failure" as const }));
  forge.atHead[HEAD] = [{ name: "code-checks", state: "success" }];
  const at = home({
    forge,
    ...(where.dir ? { dir: where.dir } : {}),
    ...(where.checkedOut ? { checkedOut: async () => where.checkedOut ?? null } : {}),
  });
  return at;
}

/** A real project folder: the old branch's commit, and the rebuild on main checked out. */
function rebuiltFolder() {
  const repo = gitRepo("meter");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", repo.dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { encoding: "utf8" },
    ).trim();
  git("checkout", "-q", "-b", OLD);
  writeFileSync(join(repo.dir, "connection.ts"), "export const remote = false;\n");
  git("add", "connection.ts");
  git("commit", "-q", "-m", "feat(connection): stop remote connections");
  const oldTip = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", NEW, "main");
  writeFileSync(join(repo.dir, "connection.ts"), "export const remote = false; // narrow\n");
  git("add", "connection.ts");
  git("commit", "-q", "-m", "feat(connection): stop remote connections, narrowly");
  return { ...repo, git, oldTip };
}

const evidence = "Rebuilt the narrowed change on main instead of rebasing the old branch.";

describe("a task whose builder rebuilt its work on a new branch", () => {
  it("reads the new branch's checks once the builder declares the rebuild, keeping the old branch", async () => {
    const folder = rebuiltFolder();
    try {
      const at = rebuilt({ dir: folder.dir });
      insertTask(at.tasks, {
        id: ID,
        repoId: REPO,
        branch: OLD,
        repoDir: folder.dir,
        worktreeDir: folder.dir,
      });

      // Before the declaration the reading is of the old branch, and says the working copy
      // has another branch checked out.
      const before = await at.service.checkTool.checkForCrew(ID);
      expect(before).toContain(OLD_FAILURES[0]);
      expect(before).toContain(REBUILD_WORDS.elsewhere(NEW, OLD));
      expect(at.tasks.get(ID)?.delivery?.headSha).toBe(OLD_HEAD);

      const answer = await at.service.checkTool.checkForCrew(ID, {
        rebuild: { branch: NEW, evidence },
      });

      expect(answer.split("\n")[0]).toBe(REBUILD_WORDS.moved(OLD, OLD_HEAD, NEW));
      for (const name of OLD_FAILURES) expect(answer).not.toContain(name);
      expect(answer).toContain("code-checks");
      expect(answer).not.toContain(REBUILD_WORDS.elsewhere(NEW, OLD));
      const record = at.tasks.get(ID);
      expect(record?.branch).toBe(NEW);
      expect(record?.delivery?.headSha).toBe(HEAD);
      expect(record?.delivery?.changeLabel).toBe(NEW);
      expect(record?.delivery?.checks?.items.map((check) => check.name)).toEqual(["code-checks"]);
      expect(record?.delivery?.formerBranches).toEqual([
        { branch: OLD, head: OLD_HEAD, at: expect.any(Number) },
      ]);
      expect(at.tasks.changeFor(ID)?.head.branch).toBe(NEW);
      // Nothing was deleted, renamed or pushed: the old branch still holds its tip.
      expect(folder.git("rev-parse", OLD)).toBe(folder.oldTip);
      expect(at.forge.calls.filter((call) => /^(openChange|close|putIn)/.test(call))).toEqual([]);
    } finally {
      folder.dispose();
    }
  });

  it("confirms its story on the new branch and joins its batch from it", async () => {
    const at = rebuilt({ checkedOut: { branch: NEW, head: HEAD, dirty: false } });
    insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
    const moved = await at.service.checkTool.checkForCrew(ID, {
      rebuild: { branch: NEW, evidence },
    });
    expect(moved.split("\n")[0]).toBe(REBUILD_WORDS.moved(OLD, OLD_HEAD, NEW));
    expect(at.tasks.get(ID)?.branch).toBe(NEW);

    at.tasks.delivery.updateChangePresentation(
      ID,
      () => ({ revisions: [{ ...STORY, taskId: ID, head: HEAD }], receipts: [] }),
      NEW,
    );
    vi.spyOn(at.service.publication, "presentationHead").mockResolvedValue(HEAD);
    expect(await at.service.publication.open(ID, { title: STORY.title, presentation: 1 })).toBe(
      BATCH_OPEN_WORDS.confirmed(NEW),
    );
    at.approvals.set(ID, HEAD);
    expect(
      await at.service.merges.merge(ID, {
        head: HEAD,
        unattended: false,
        beforeDispatch: () => undefined,
      }),
    ).toMatchObject({ ok: false, stop: "queue" });
    await at.pass();
    expect(at.open()?.members).toMatchObject([{ taskId: ID, branch: NEW, head: HEAD }]);
    expect(at.forge.calls.filter((call) => call.startsWith(`openChange ${NEW}`))).toEqual([]);
  });

  it("keeps the old branch's story under its own name", async () => {
    const at = rebuilt({ checkedOut: { branch: NEW, head: HEAD, dirty: false } });
    insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
    // A story saved before stories named their branch is the own branch's.
    at.tasks.delivery.updateChangePresentation(ID, () => ({
      revisions: [{ ...STORY, taskId: ID, head: OLD_HEAD }],
      receipts: [],
    }));
    await at.service.checkTool.checkForCrew(ID, { rebuild: { branch: NEW, evidence } });
    expect(at.tasks.delivery.changePresentation(ID)).toBeUndefined();
    expect(at.tasks.delivery.changePresentation(ID, OLD)?.revisions[0]?.head).toBe(OLD_HEAD);
  });

  describe("refuses, moving nothing,", () => {
    const refusedWith = async (
      at: ReturnType<typeof rebuilt>,
      branch: string,
      expected: string,
    ) => {
      const before = at.tasks.get(ID);
      expect(await at.service.checkTool.checkForCrew(ID, { rebuild: { branch, evidence } })).toBe(
        expected,
      );
      expect(at.tasks.get(ID)?.branch).toBe(OLD);
      expect(at.tasks.get(ID)?.delivery).toEqual(before?.delivery);
    };

    it("a branch the working copy does not have checked out", async () => {
      const at = rebuilt({ checkedOut: { branch: OLD, head: OLD_HEAD, dirty: false } });
      insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
      await refusedWith(at, NEW, REBUILD_WORDS.notCheckedOut(NEW, OLD));
    });

    it("the branch the work goes into", async () => {
      const at = rebuilt({ checkedOut: { branch: "main", head: HEAD, dirty: false } });
      insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
      await refusedWith(at, "main", REBUILD_WORDS.workGoesInto("main"));
    });

    it("another task's branch", async () => {
      const at = rebuilt({ checkedOut: { branch: NEW, head: HEAD, dirty: false } });
      insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
      insertTask(at.tasks, { id: "ee99ff00", repoId: REPO, branch: NEW });
      await refusedWith(at, NEW, REBUILD_WORDS.another(NEW));
    });

    it("while the captain's merge approval stands on the old branch", async () => {
      const at = rebuilt({ checkedOut: { branch: NEW, head: HEAD, dirty: false } });
      insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
      at.tasks.delivery.recordPermissionRecords(ID, {
        mergeAuthorization: standingApproval(),
      });
      await refusedWith(at, NEW, REBUILD_WORDS.approved(OLD));
    });

    it("beside another field", async () => {
      const at = rebuilt({ checkedOut: { branch: NEW, head: HEAD, dirty: false } });
      insertTask(at.tasks, { id: ID, repoId: REPO, branch: OLD, deviceId: "mini" });
      const before = at.tasks.get(ID)?.delivery;
      expect(
        await at.service.checkTool.checkForCrew(ID, {
          rebuild: { branch: NEW, evidence },
          pull: 12,
        }),
      ).toBe(REBUILD_WORDS.beside(["pull"]));
      expect(at.tasks.get(ID)?.branch).toBe(OLD);
      expect(at.tasks.get(ID)?.delivery).toEqual(before);
    });
  });
});
