import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { chooseAccountSource } from "./accountPersonalSource";
import { AccountVault } from "./accountVault";

/**
 * The choice of where a Claude account reads its personal files
 * (docs/personal-resources.md, "A folder for an account"): checked as it is
 * made, saved with the account and read back as the account view's source.
 */
function vaultWith(accounts: { id: string; providerId: string }[]) {
  const paths = appPathsFor(scratchDir("infinitary-vault-source-"));
  mkdirSync(paths.accountsDir, { recursive: true });
  writeFileSync(
    join(paths.accountsDir, "registry.json"),
    JSON.stringify({
      version: 1,
      pins: {},
      accounts: accounts.map((account) => ({
        ...account,
        kind: "subscription_oauth",
        label: account.id,
        enabled: true,
        createdAt: 1,
      })),
    }),
  );
  return { paths, vault: () => AccountVault.create(paths) };
}

const folder = () => {
  const dir = join(scratchDir("infinitary-source-folder-"), ".claude-work");
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "CLAUDE.md"), "Ops rules.");
  return dir;
};

describe("an account's personal source", () => {
  const world = () =>
    vaultWith([
      { id: "acct_claude_a", providerId: "anthropic-claude" },
      { id: "acct_claude_b", providerId: "anthropic-claude" },
      { id: "acct_codex", providerId: "openai-codex" },
    ]);

  it("is Home until a folder is chosen, and each account keeps its own choice", async () => {
    const { vault } = world();
    const ops = folder();
    const first = vault();
    expect(first.get("acct_claude_a")?.personalSource).toBeUndefined();
    expect(await chooseAccountSource(first, "acct_claude_b", ops)).toEqual({ ok: true });
    expect(first.get("acct_claude_b")?.personalSource).toBe(realpathSync(ops));
    expect(first.get("acct_claude_a")?.personalSource).toBeUndefined();
    // Saved with the account: another vault over the same registry reads it.
    expect(vault().get("acct_claude_b")?.personalSource).toBe(realpathSync(ops));
  });

  it("returns to Home when the choice is cleared", async () => {
    const { vault } = world();
    const first = vault();
    await chooseAccountSource(first, "acct_claude_a", folder());
    expect(await chooseAccountSource(first, "acct_claude_a", null)).toEqual({ ok: true });
    expect(vault().get("acct_claude_a")?.personalSource).toBeUndefined();
  });

  it("saves the folder a link leads to", async () => {
    const { vault } = world();
    const real = folder();
    const link = join(scratchDir("infinitary-source-link-"), "ops");
    symlinkSync(real, link);
    const first = vault();
    await chooseAccountSource(first, "acct_claude_a", link);
    expect(first.get("acct_claude_a")?.personalSource).toBe(realpathSync(real));
  });

  it("leaves the account as it was when the folder fails its checks, and says why", async () => {
    const { vault } = world();
    const first = vault();
    const ops = folder();
    await chooseAccountSource(first, "acct_claude_a", ops);
    const empty = scratchDir("infinitary-source-empty-");
    expect(await chooseAccountSource(first, "acct_claude_a", empty)).toEqual({
      ok: false,
      why: "nothing-to-read",
    });
    expect(await chooseAccountSource(first, "acct_claude_a", "relative")).toEqual({
      ok: false,
      why: "not-absolute",
    });
    expect(first.get("acct_claude_a")?.personalSource).toBe(realpathSync(ops));
  });

  it("takes no folder for an account of another provider", async () => {
    const { vault } = world();
    const first = vault();
    expect(await chooseAccountSource(first, "acct_codex", folder())).toEqual({
      ok: false,
      why: "not-claude",
    });
    expect(first.get("acct_codex")?.personalSource).toBeUndefined();
  });

  it("shows the source on the account's view", async () => {
    const { vault } = world();
    const first = vault();
    const ops = folder();
    await chooseAccountSource(first, "acct_claude_b", ops);
    const views = await first.views();
    expect(views.find((view) => view.id === "acct_claude_b")?.personalSource).toBe(
      realpathSync(ops),
    );
    expect(views.find((view) => view.id === "acct_claude_a")?.personalSource).toBeUndefined();
  });
});
