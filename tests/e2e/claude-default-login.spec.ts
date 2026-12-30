import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { writeLoginShellStub } from "../../src/core/loginShellStub";
import { SUBSCRIPTIONS_WORDS } from "../../src/renderer/src/settings/subscriptionsWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { claudeOwnFolderHome, signedInClaudeHome, writeMockClaudeClient } from "./mockClaudeClient";
import { starterFor } from "./starters";

/**
 * CD-1=B first-run: a missing machine Claude login is a real affordance,
 * not a dead meter or a "sign in again" error. The isolated desktop host
 * never reaches the person's real Keychain, even on service-only lookup.
 * These tests own the first-run affordance; pasted-code login is exercised
 * by the injected-backend tests and device-sign-ins journey.
 */

const CLAUDE_PERSONAL = "acct_claude_firstrun";

test("a signed-out local command leaves first launch open and asks for a terminal sign-in", async () => {
  const userDataDir = scratchDir("infinitary-e2e-");
  const app = await launchApp({
    userDataDir,
    env: { INFINITARY_CLAUDE_CLI: writeMockClaudeClient(join(userDataDir, "bin")) },
  });
  try {
    const { page } = app;
    await page.getByRole("button", { name: /^This computer / }).click();
    const gate = page.locator("[data-first-run-gate]");
    await gate.getByRole("button", { name: "Use local Claude setup" }).click();
    await expect(gate).toContainText(m.accountsClaudeLocalSignedOut(), { timeout: 15_000 });
    expect(await page.evaluate(() => window.infinitary.accounts.list())).toEqual([]);
    await expect(gate.getByRole("button", { name: "Connect Claude" })).toBeEnabled();
  } finally {
    await app.close();
  }
});

test("a local Claude setup connects from the keyboard without sharing the wrapper's identity", async () => {
  const userDataDir = scratchDir("infinitary-e2e-");
  const client = writeMockClaudeClient(join(userDataDir, "bin"), {
    plan: "enterprise",
    email: "private-wrapper-identity",
  });
  const app = await launchApp({
    userDataDir,
    prepareHome: signedInClaudeHome,
    env: { INFINITARY_CLAUDE_CLI: client },
  });
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Intelligence" }).click();
    const local = page.getByRole("button", { name: "Use local Claude setup" });
    await local.press("Enter");
    const account = page.locator("[data-account-row]").filter({ hasText: "Local Claude" });
    await expect(account).toBeVisible({ timeout: 15_000 });
    await expect(local).toHaveCount(0);
    await expect(account).toContainText(m.accountsClaudeLocalLimits());
    await expect(account.getByTestId("quota-micro-meter")).toHaveCount(0);
    const accounts = await page.evaluate(() => window.infinitary.accounts.list());
    expect(accounts).toMatchObject([{ connected: true, localClaude: true }]);
    expect(JSON.stringify(accounts)).not.toContain("private-wrapper-identity");
    expect(JSON.stringify(accounts)).not.toContain(client);
    const [added] = accounts;
    if (!added) throw new Error("Missing local Claude account");
    await page.evaluate((id) => window.infinitary.accounts.remove(id), added.id);
    await expect(local).toBeVisible();
    // A disconnect must leave the original sign-in usable.
    await local.click();
    await expect(account).toBeVisible();
  } finally {
    await app.close();
  }
});

/** `claude` in `dir`: the stand-in `client` under a name of its own, noting each command it is given. */
function namedClient(dir: string, name: string, client: string, log: string) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "claude");
  writeFileSync(
    path,
    `#!/bin/sh\necho "${name} $*" >> '${log}'\nexec '${process.execPath}' '${client}' "$@"\n`,
  );
  chmodSync(path, 0o755);
}

// The review of #1682: with both installed, the app connected the installer's
// client. The journeys above name one client in INFINITARY_CLAUDE_CLI, which skips the lookup.
test("the local setup is the command a terminal runs, with another client installed beside it", async () => {
  const homeDir = scratchDir("infinitary-home-");
  const userDataDir = scratchDir("infinitary-e2e-");
  const log = join(homeDir, "claude-commands");
  const client = writeMockClaudeClient(join(homeDir, "stand-in"), { plan: "enterprise" });
  const company = join(homeDir, "company", "bin");
  const installed = join(homeDir, ".local", "bin");
  namedClient(company, "company", client, log);
  namedClient(installed, "installed", client, log);
  const { shell } = writeLoginShellStub(join(homeDir, "shell"), {
    interactive: `PATH='${company}:${installed}:/usr/bin:/bin'`,
  });
  const launch = () =>
    launchApp({
      userDataDir,
      homeDir,
      prepareHome: signedInClaudeHome,
      env: { INFINITARY_CLAUDE_CLI: "", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: shell },
    });
  // The app asks the ordinary client for its version whether or not it is connected.
  const answered = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line && !line.endsWith(" --version"))
      .map((line) => line.split(" ")[0]);
  const connected = async (app: LaunchedApp) => {
    await expect
      .poll(() => app.page.evaluate(() => window.infinitary.accounts.list()), { timeout: 15_000 })
      .toMatchObject([{ connected: true, localClaude: true }]);
    expect(new Set(answered())).toEqual(new Set(["company"]));
  };
  const app = await launch();
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Intelligence" }).click();
    await page.getByRole("button", { name: "Use local Claude setup" }).click();
    await expect(
      page.locator("[data-account-row]").filter({ hasText: "Local Claude" }),
    ).toBeVisible({ timeout: 15_000 });
    await connected(app);
  } finally {
    await app.close();
  }
  const reopened = await launch();
  try {
    await connected(reopened);
  } finally {
    await reopened.close();
  }
});

function seedDisconnectedClaude(userDataDir: string) {
  seedAccountStore(userDataDir, "anthropic-claude", CLAUDE_PERSONAL, {
    recursive: true,
    mode: 0o700,
  });
  seedAccountRegistry(
    userDataDir,
    [
      {
        id: CLAUDE_PERSONAL,
        providerId: "anthropic-claude",
        kind: "subscription_oauth",
        label: "Personal",
        enabled: true,
        createdAt: Date.parse("2026-08-01T00:00:00Z"),
      },
    ],
    {},
    { mode: 0o600 },
  );
}

test("a missing Claude login keeps the gate up and offers Sign in, never a sign-in-again", async () => {
  const userDataDir = scratchDir("infinitary-e2e-");
  seedDisconnectedClaude(userDataDir);
  const app = await launchApp({
    userDataDir,
    // The account has its own folder, as every account connected since each
    // kept one does, and no login is in it.
    prepareHome: claudeOwnFolderHome(userDataDir, { signedIn: false }),
    env: { INFINITARY_CLAUDE_CLI: writeMockClaudeClient(join(userDataDir, "bin")) },
  });
  try {
    // Claude can run the Firstmate (W1), but not a login that is not signed
    // in: the first-launch gate stays up, and its Claude chip says it cannot.
    const gate = app.page.locator("[data-first-run-gate]");
    await expect(gate).toHaveAttribute("data-first-run-gate", "open", { timeout: 20_000 });
    await expect(gate.locator(`[data-connect-account="anthropic-claude"]`)).toHaveAttribute(
      "data-unavailable",
      "true",
      { timeout: 15_000 },
    );

    // The way in is a first sign-in: the row offers it, and shows no meter
    // for an allowance nobody has read.
    await app.page.getByRole("button", { name: "Settings", exact: true }).click();
    await app.page.getByRole("tab", { name: "Intelligence" }).click();
    const row = app.page.locator(`[data-account-row="${CLAUDE_PERSONAL}"]`);
    await expect(row.getByRole("button", { name: "Sign in" })).toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId("quota-micro-meter")).toHaveCount(0);
    // First-run is not needs_reauth: nothing claims the login lapsed.
    const account = await app.page.evaluate(
      async (id) => (await window.infinitary.accounts.list()).find((each) => each.id === id),
      CLAUDE_PERSONAL,
    );
    expect(account).toMatchObject({ connected: false });
    expect(account?.needsReauth ?? false).toBe(false);
  } finally {
    await app.close();
  }
});

test("Connect Claude on a machine with no account is the first-run chip", async () => {
  const userDataDir = scratchDir("infinitary-e2e-");
  const app = await launchApp({
    userDataDir,
    env: { INFINITARY_CLAUDE_CLI: writeMockClaudeClient(join(userDataDir, "bin")) },
  });
  try {
    await app.page.getByRole("button", { name: "Settings", exact: true }).click();
    await app.page.getByRole("tab", { name: "Intelligence" }).click();
    await expect(app.page.getByRole("button", { name: "Connect Claude" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(app.page.getByText(SUBSCRIPTIONS_WORDS.claudeFirstRun)).toHaveCount(0);
    // Every Claude chip is that first-run chip, never the one that adds
    // another account: the chip is found by its provider, not its words.
    const claudeChips = app.page.locator('[data-connect-provider="anthropic-claude"]');
    await expect(claudeChips).not.toHaveCount(0);
    for (const chip of await claudeChips.all())
      await expect(chip).toHaveAccessibleName("Connect Claude");
    // Claude can run the Firstmate, but not without a login: picking a
    // Claude model says so, and pins nothing.
    const refusal = await app.page.evaluate(
      (id) =>
        window.infinitary.settings
          .setFirstmateModel({ provider: "anthropic-claude", id })
          .then(() => null)
          .catch((error: Error) => error.message),
      starterFor("anthropic-claude", "medium"),
    );
    expect(refusal).toContain("Claude is not connected.");
    const model = await app.page.evaluate(() => window.infinitary.settings.getFirstmateModel());
    expect(model?.provider).not.toBe("anthropic-claude");
  } finally {
    await app.close();
  }
});
