import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountView } from "@shared/accounts";
import type { RepoSetupSpec } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreServices } from "../coreServices";
import { RepoRegistry } from "../workspace/repoRegistry";
import {
  accountOfferFor,
  applyProjectAccount,
  requireProjectAccount,
  setProjectAccount,
} from "./projectAccount";

/**
 * Choosing a project's Account (docs/subscriptions-tab.md, "A project's
 * Account"): only an account whose Use on includes the project is taken, a
 * refusal names what passes, and nothing is written when it refuses.
 */
const account = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
  id,
  providerId: "anthropic-claude",
  kind: "subscription_oauth",
  label,
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
  ...extra,
});

async function world(accounts: AccountView[]) {
  const repos = new RepoRegistry(freshDatabase(), scratchDir("infinitary-fleet-"));
  const { repo } = await repos.setup({ kind: "init", name: "observatory" });
  const projectId = repos.projectOf(repo.id)?.id ?? "";
  const invalidated: string[] = [];
  const services = {
    repos,
    vault: { views: async () => accounts },
    deviceSignIns: { read: async () => [] },
    tasks: { invalidatePresentation: (what: string) => void invalidated.push(what) },
  } as unknown as Pick<CoreServices, "repos" | "tasks" | "vault" | "deviceSignIns">;
  return { services, repos, projectId, invalidated };
}

describe("choosing a project's account", () => {
  it("fixes an account the project's Use on allows and has the board read its projects again", async () => {
    const { services, repos, projectId, invalidated } = await world([account("acct_b", "Studio")]);
    await expect(setProjectAccount(services, projectId, "acct_b")).resolves.toEqual({
      id: projectId,
      account: "acct_b",
      was: null,
    });
    expect(repos.projectAccount(projectId)).toBe("acct_b");
    expect(invalidated).toEqual(["projects"]);
  });

  it("refuses an account whose Use on leaves the project out, naming the one that passes, and writes nothing", async () => {
    const { services, repos, projectId } = await world([
      account("acct_a", "Work", { useOn: ["proj-other"] }),
      account("acct_b", "Studio"),
    ]);
    await expect(setProjectAccount(services, projectId, "acct_a")).rejects.toThrow(/Studio/);
    expect(repos.projectAccount(projectId)).toBeUndefined();
  });

  it("refuses a paused account, which no work could run on, naming the one that passes", async () => {
    const { services, repos, projectId } = await world([
      account("acct_a", "Work", { enabled: false }),
      account("acct_b", "Studio"),
    ]);
    await expect(setProjectAccount(services, projectId, "acct_a")).rejects.toThrow(
      "Claude Work may not run this project's work. Choose one of: Claude Studio.",
    );
    expect(repos.projectAccount(projectId)).toBeUndefined();
  });

  it("refuses an account nothing holds when none passes", async () => {
    const { services, projectId } = await world([]);
    await expect(setProjectAccount(services, projectId, "acct_gone")).rejects.toThrow();
  });

  it("takes the account back with null, even one removed since", async () => {
    const { services, repos, projectId } = await world([account("acct_b", "Studio")]);
    await setProjectAccount(services, projectId, "acct_b");
    vi.spyOn(services.vault, "views").mockResolvedValue([]);
    await expect(setProjectAccount(services, projectId, null)).resolves.toMatchObject({
      account: null,
      was: "acct_b",
    });
    expect(repos.projectAccount(projectId)).toBeUndefined();
  });
});

/**
 * A folder inside a project that fixed an account is added only once the
 * person chose its account (docs/subscriptions-tab.md, "A project's
 * Account"): the offer names the question, the core refuses the add without
 * the answer, and the confirmed account is fixed once the project is saved.
 */
describe("asking before a folder inside a project that fixed an account is added", () => {
  async function nested(accounts: AccountView[], parentFixed: string | undefined) {
    const parent = await world(accounts);
    const folder = scratchDir("infinitary-parent-");
    const held = await parent.repos.setup({ kind: "adopt", path: folder });
    const heldId = parent.repos.projectOf(held.repo.id)?.id ?? "";
    if (parentFixed) parent.repos.setProjectAccount(heldId, parentFixed);
    const inner = join(folder, "dome");
    for (const dir of [".git/objects", ".git/refs/heads"])
      mkdirSync(join(inner, dir), { recursive: true });
    writeFileSync(join(inner, ".git/HEAD"), "ref: refs/heads/main\n");
    const spec: RepoSetupSpec = { kind: "adopt", path: inner };
    return { ...parent, spec };
  }
  const studio = account("acct_b", "Studio");
  const work = account("acct_a", "Work", { useOn: ["proj-other"] });

  it("offers the holder's account, preselected, with the accounts the new project may fix", async () => {
    const { services, spec } = await nested([studio, account("acct_c", "Lab")], "acct_b");
    await expect(accountOfferFor(services, spec)).resolves.toEqual({
      proposed: { key: "acct_b", name: "Claude Studio", serves: true },
      accounts: [
        { key: "acct_b", name: "Claude Studio" },
        { key: "acct_c", name: "Claude Lab" },
      ],
    });
  });

  it("says the holder's account cannot serve when its Use on leaves a new project out, and offers the rest", async () => {
    const { services, spec } = await nested([work, studio], "acct_a");
    await expect(accountOfferFor(services, spec)).resolves.toEqual({
      proposed: { key: "acct_a", name: "Claude Work", serves: false },
      accounts: [{ key: "acct_b", name: "Claude Studio" }],
    });
  });

  it("offers an account whose Use on lists projects only when the person is allowing it to take the new one", async () => {
    const { services, spec } = await nested([work, studio], "acct_a");
    const offer = await accountOfferFor(services, spec, [{ accountId: "acct_a" }]);
    expect(offer?.proposed.serves).toBe(true);
  });

  it("asks nothing for a folder that joins a project, one on the list, or one whose holder fixed no account", async () => {
    const free = await nested([studio], undefined);
    await expect(accountOfferFor(free.services, free.spec)).resolves.toBeUndefined();
    const held = await nested([studio], "acct_b");
    await expect(
      accountOfferFor(held.services, { ...held.spec, project: "OBS" }),
    ).resolves.toBeUndefined();
    const inside = held.repos.list()[0]?.path ?? "";
    await expect(
      accountOfferFor(held.services, { kind: "adopt", path: inside }),
    ).resolves.toBeUndefined();
  });

  it("refuses the add with no answer, naming the account and writing nothing", async () => {
    const { services, repos, spec } = await nested([studio], "acct_b");
    const before = repos.list().length;
    await expect(requireProjectAccount(services, spec)).rejects.toThrow(
      "This folder is inside a project that uses only Claude Studio. Choose the account the new project uses before it is added.",
    );
    expect(repos.list()).toHaveLength(before);
  });

  it("refuses the add with no answer, naming why the holder's account cannot serve", async () => {
    const { services, spec } = await nested([work, studio], "acct_a");
    await expect(requireProjectAccount(services, spec)).rejects.toThrow(
      "that account's Use on leaves out a new project",
    );
  });

  it("takes the person's own account or any account, and refuses one that cannot serve, naming what passes", async () => {
    const { services, spec } = await nested([work, studio], "acct_a");
    await expect(
      requireProjectAccount(services, { ...spec, projectAccount: "acct_b" } as RepoSetupSpec),
    ).resolves.toBeUndefined();
    await expect(
      requireProjectAccount(services, { ...spec, projectAccount: null } as RepoSetupSpec),
    ).resolves.toBeUndefined();
    await expect(
      requireProjectAccount(services, { ...spec, projectAccount: "acct_a" } as RepoSetupSpec),
    ).rejects.toThrow("Claude Work may not run this project's work. Choose one of: Claude Studio.");
  });

  it("holds a clone to the account the card showed: one the new project may fix, or none given", async () => {
    const { services, repos } = await nested([work, studio], "acct_a");
    const clone = { kind: "clone", origin: "https://example.com/dome.git" } as const;
    await expect(requireProjectAccount(services, clone)).resolves.toBeUndefined();
    await expect(
      requireProjectAccount(services, { ...clone, projectAccount: "acct_b" }),
    ).resolves.toBeUndefined();
    await expect(
      requireProjectAccount(services, { ...clone, projectAccount: "acct_gone" }),
    ).rejects.toThrow("Choose one of: Claude Studio.");
    const { repo } = await repos.setup({ kind: "init", name: "domeclone" });
    const childId = repos.projectOf(repo.id)?.id ?? "";
    await applyProjectAccount(services, childId, { ...clone, projectAccount: "acct_b" });
    expect(repos.projectAccount(childId)).toBe("acct_b");
  });

  it("fixes the confirmed account on the saved project and says nothing", async () => {
    const { services, repos, spec } = await nested([studio], "acct_b");
    const { repo } = await repos.setup({ kind: "init", name: "dome" });
    const childId = repos.projectOf(repo.id)?.id ?? "";
    await expect(
      applyProjectAccount(services, childId, {
        ...spec,
        projectAccount: "acct_b",
      } as RepoSetupSpec),
    ).resolves.toBeUndefined();
    expect(repos.projectAccount(childId)).toBe("acct_b");
  });

  it("leaves any account when the person chose that, and for a setup that asked nothing", async () => {
    const { services, repos, spec } = await nested([studio], "acct_b");
    const { repo } = await repos.setup({ kind: "init", name: "dome" });
    const childId = repos.projectOf(repo.id)?.id ?? "";
    await applyProjectAccount(services, childId, {
      ...spec,
      projectAccount: null,
    } as RepoSetupSpec);
    await applyProjectAccount(services, childId, spec);
    expect(repos.projectAccount(childId)).toBeUndefined();
  });

  it("returns the note when the saved project cannot take the account after all, naming the reason", async () => {
    const { services, repos, spec } = await nested([work, studio], "acct_a");
    const { repo } = await repos.setup({ kind: "init", name: "dome" });
    const childId = repos.projectOf(repo.id)?.id ?? "";
    await expect(
      applyProjectAccount(services, childId, {
        ...spec,
        projectAccount: "acct_a",
      } as RepoSetupSpec),
    ).resolves.toBe(
      "The account chosen for this project was not taken. Claude Work may not run this project's work. Choose one of: Claude Studio.",
    );
    expect(repos.projectAccount(childId)).toBeUndefined();
  });
});
