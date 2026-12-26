import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type AccountBackend, type AccountRef, statusFromHealth } from "../accounts/accountBackend";
import type { CredentialHealth } from "../accounts/credentialHealth";
import { appPathsFor } from "../paths";
import { AccountVault } from "./accountVault";
import type { AuthInteractionBridge } from "./piAuth";

const bridge: AuthInteractionBridge = {
  prompt: async () => "answer",
  notify: () => {},
  openExternal: async () => {},
};

/** Who a sign-in lands on: `login` stands for the account and organization digest. */
type Person = { email?: string; login: string; access?: "organization" };

const WORK: Person = { email: "sam@example.com", login: "sam-at-work" };
const PERSONAL: Person = { email: "sam@example.com", login: "sam-personal" };
const SPARE: Person = { email: "spare@example.com", login: "spare" };
const ACCESS: Person = { login: "access:token-command", access: "organization" };

function world() {
  const paths = appPathsFor(scratchDir("infinitary-claude-sign-back-"));
  let next: Person | "cancel" = WORK;
  // Beside the account's own files, as the real record of its Claude folder is.
  const loginFile = (ref: AccountRef) => join(ref.dir, "signed-in.json");
  const health = async (ref: AccountRef): Promise<CredentialHealth> => {
    let person: Person;
    try {
      person = JSON.parse(readFileSync(loginFile(ref), "utf8")) as Person;
    } catch {
      return { state: "unsigned" };
    }
    return {
      state: "healthy",
      authType: "oauth",
      ...(person.access ? { access: person.access } : {}),
      ...(person.email ? { identity: { label: person.email, plan: "Max" } } : {}),
      stamp: { login: person.login },
    };
  };
  const backend: AccountBackend = {
    id: "claude",
    authTypes: () => ["oauth"],
    login: async (request) => {
      if (next === "cancel") throw new Error("The sign-in was cancelled.");
      writeFileSync(loginFile(request), JSON.stringify(next));
    },
    logout: async (ref) => {
      rmSync(loginFile(ref), { force: true });
      return { login: "kept" };
    },
    health,
    renew: async () => ({ outcome: "unsupported" }),
    status: async (ref) => statusFromHealth(await health(ref)),
    binding: (ref) => ({ via: "own-folder", configDir: ref.dir }),
  };
  /** A vault over the same saved accounts, as the next start of the app opens it. */
  const open = (holdSeat?: (accountId: string) => Promise<() => void>) =>
    AccountVault.create(paths, { backends: [backend], ...(holdSeat ? { holdSeat } : {}) });
  const vault = open();
  return {
    paths,
    vault,
    open,
    connect: (who: Person | "cancel", on = vault) => {
      next = who;
      return on.add(CLAUDE_PROVIDER_ID, "oauth", bridge);
    },
    loseLogin: (accountId: string) =>
      rmSync(join(paths.accountsDir, CLAUDE_PROVIDER_ID, accountId, "signed-in.json")),
  };
}

// The ask: signing a Claude account out and in again must not change its id,
// since a project's account rule and the account's own settings go by that id.
describe("signing a removed Claude account in again", () => {
  it("keeps the id and every setting across a restart", async () => {
    const w = world();
    const work = await w.connect(WORK);
    await w.connect(SPARE);
    w.vault.setUseOn(work.id, ["project-one"]);
    w.vault.setPin(CLAUDE_PROVIDER_ID, work.id);
    w.vault.setKeepGoingOnCredits(work.id, true);
    w.vault.setAllowanceReader(work.id, "read-allowance");
    w.vault.setEnabled(work.id, false);
    await w.vault.remove(work.id);
    expect(w.vault.list(CLAUDE_PROVIDER_ID)).toHaveLength(1);

    const back = await w.connect(WORK, w.open());

    expect(back.id).toBe(work.id);
    const again = w.open();
    expect(again.list(CLAUDE_PROVIDER_ID).find((row) => row.id === work.id)).toMatchObject({
      createdAt: work.createdAt,
      enabled: false,
      useOn: ["project-one"],
      keepGoingOnCredits: true,
      allowanceReader: "read-allowance",
    });
    expect(again.pinnedAccount(CLAUDE_PROVIDER_ID)).toBe(work.id);
    expect(await again.status(work.id)).toMatchObject({ connected: true });
  });

  it("keeps the id each time, and leaves no store behind", async () => {
    const w = world();
    const work = await w.connect(WORK);
    for (let round = 0; round < 2; round += 1) {
      await w.vault.remove(work.id);
      expect((await w.connect(WORK)).id).toBe(work.id);
    }
    expect(readdirSync(join(w.paths.accountsDir, CLAUDE_PROVIDER_ID))).toEqual([work.id]);
  });

  it("knows the account when its login was already gone at removal", async () => {
    const w = world();
    const work = await w.connect(WORK);
    w.loseLogin(work.id);
    await w.vault.remove(work.id);

    expect((await w.connect(WORK)).id).toBe(work.id);
  });

  it("gives another organization under the same email a new id, and keeps the removed one", async () => {
    const w = world();
    const work = await w.connect(WORK);
    w.vault.setUseOn(work.id, ["project-one"]);
    await w.vault.remove(work.id);

    const personal = await w.connect(PERSONAL);
    expect(personal.id).not.toBe(work.id);
    expect(personal.useOn).toBeUndefined();

    expect(await w.connect(WORK)).toMatchObject({ id: work.id, useOn: ["project-one"] });
  });

  it("keeps access set up for Claude Code apart from a person's login", async () => {
    const w = world();
    const access = await w.connect(ACCESS);
    await w.vault.remove(access.id);

    const person = await w.connect(WORK);
    expect(person.id).not.toBe(access.id);
    await w.vault.remove(person.id);

    expect((await w.connect(ACCESS)).id).toBe(access.id);
  });

  it("still knows the account after a sign-in that was cancelled", async () => {
    const w = world();
    const work = await w.connect(WORK);
    await w.vault.remove(work.id);
    await expect(w.connect("cancel")).rejects.toThrow("cancelled");

    expect((await w.connect(WORK)).id).toBe(work.id);
  });

  // The bug: a kept file that could not be written stopped the account change halfway.
  it("connects, pins and disconnects while the kept file cannot be written", async () => {
    const w = world();
    const spare = await w.connect(SPARE);
    const work = await w.connect(WORK);
    w.vault.setPin(CLAUDE_PROVIDER_ID, work.id);
    await w.vault.remove(work.id);
    const kept = join(w.paths.accountsDir, "claude-signed-out.json");
    chmodSync(kept, 0o400);
    try {
      expect(() => writeFileSync(kept, "")).toThrow();

      w.vault.setPin(CLAUDE_PROVIDER_ID, spare.id);
      expect((await w.connect(WORK)).id).toBe(work.id);
      await w.vault.remove(work.id);

      expect(
        w
          .open()
          .list(CLAUDE_PROVIDER_ID)
          .map((row) => row.id),
      ).toEqual([spare.id]);
    } finally {
      chmodSync(kept, 0o600);
    }
  });

  // The bug: a store that could not be moved rejected a sign-in that had worked.
  it("connects as a new account when the store cannot be moved", async () => {
    const w = world();
    const work = await w.connect(WORK);
    await w.vault.remove(work.id);
    vi.spyOn(w.vault as unknown as { moveStoreDir: () => void }, "moveStoreDir").mockImplementation(
      () => {
        throw new Error("EPERM: operation not permitted, rename");
      },
    );

    const fresh = await w.connect(WORK);

    expect(fresh.id).not.toBe(work.id);
    const again = w.open();
    expect(again.list(CLAUDE_PROVIDER_ID).map((row) => row.id)).toEqual([fresh.id]);
    expect(await again.status(fresh.id)).toMatchObject({ connected: true });
  });

  // The rule: account changes under way at once each keep what the others saved.
  it("saves both accounts when two are disconnected at once", async () => {
    const w = world();
    const work = await w.connect(WORK);
    const spare = await w.connect(SPARE);
    await Promise.all([w.vault.remove(work.id), w.vault.remove(spare.id)]);

    const again = w.open();
    expect((await w.connect(WORK, again)).id).toBe(work.id);
    expect((await w.connect(SPARE, again)).id).toBe(spare.id);
  });

  // The bug: the first mate's seat came free while the signed-out account was
  // still listed, so a waiting message could start on it.
  it("frees the first mate's seat only once the account is gone", async () => {
    const w = world();
    const work = await w.connect(WORK);
    const listed: string[][] = [];
    const vault = w.open(async () => () => {
      listed.push(vault.list(CLAUDE_PROVIDER_ID).map((row) => row.id));
    });

    await vault.remove(work.id);

    expect(listed).toEqual([[]]);
  });

  it("leaves the crew pin off when it was cleared while the account was coming back", async () => {
    const w = world();
    const work = await w.connect(WORK);
    w.vault.setPin(CLAUDE_PROVIDER_ID, work.id);
    await w.vault.remove(work.id);
    const inner = w.vault as unknown as {
      moveStoreDir: (providerId: string, from: string, to: string) => Promise<void>;
    };
    const move = inner.moveStoreDir.bind(w.vault);
    vi.spyOn(inner, "moveStoreDir").mockImplementation(async (...args) => {
      await move(...args);
      w.vault.setPin(CLAUDE_PROVIDER_ID, null);
    });

    expect((await w.connect(WORK)).id).toBe(work.id);
    expect(w.vault.pinnedAccount(CLAUDE_PROVIDER_ID)).toBeUndefined();
  });

  it.each([
    ["another account", true],
    ["no account", false],
  ])("leaves the crew pin on %s when that was chosen since", async (_name, another) => {
    const w = world();
    const work = await w.connect(WORK);
    const spare = await w.connect(SPARE);
    w.vault.setPin(CLAUDE_PROVIDER_ID, work.id);
    await w.vault.remove(work.id);
    const chosen = another ? spare.id : null;
    w.vault.setPin(CLAUDE_PROVIDER_ID, chosen);

    await w.connect(WORK);

    expect(w.vault.pinnedAccount(CLAUDE_PROVIDER_ID)).toBe(chosen ?? undefined);
  });
});
