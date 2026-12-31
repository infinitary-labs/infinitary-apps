import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { projectSignInWords } from "../../src/renderer/src/settings/addProjectWords";
import {
  FORGE_SECTION_WORDS,
  forgeRefusedText,
  forgeSignInTitle,
  GITEA,
} from "../../src/shared/forges";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import * as gt from "./giteaStub";
import { redirectGitClones } from "./homeFixtures";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, regionShotAbove } from "./pictures";
import { expectNoCard, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

// Typed from what a person reads on the form, not from the formatter that draws it.
const ADDRESS_PROBLEM = "Enter your Gitea address, such as gitea.example.com.";
const enter = (target: Locator) => pressKey(target, "Enter");

test("signs in to a Gitea server with an access token, refuses a bad one and clones a listed project", async () => {
  const [home, userDataDir, sources] = [
    scratchDir("fm-gitea-home-"),
    scratchDir("fm-gitea-data-"),
    scratchDir("fm-gitea-source-"),
  ];
  const source = join(sources, "field-notes");
  const commitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@localhost",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@localhost",
  };
  const git = (args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", env: commitEnv }).trim();
  git(["init", "-q", "-b", "main", source]);
  git(["-C", source, "commit", "--allow-empty", "-m", "test: initial field-notes"]);
  const origin = `https://${gt.GITEA_STUB_HOST}/${gt.GITEA_STUB_PROJECT}.git`;
  redirectGitClones(home, [{ origin, local: source.replaceAll("\\", "/") }]);
  const stub = await gt.startGiteaStub();
  const gitEnv = { GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  const env = { ...stub.env, ...gitEnv };
  const launched = await launchApp({ homeDir: home, userDataDir, withMockProvider: true, env });
  const evidence = process.env.INFINITARY_GITEA_PICTURES;
  const hero = process.env.INFINITARY_GITEA_HERO === "1";
  try {
    const { page } = launched;
    const win = (width: number) => resizeWindow(launched.app, page, { width, height: 800 });
    const btn = (name: string) => page.getByRole("button", { name, exact: true });
    const tab = (name: string) => enter(page.getByRole("tab", { name, exact: true }));
    await win(1280);
    await btn("Settings").click();
    await tab("Integrations");
    const section = page.locator("[data-integrations]");
    await launched.app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await enter(section.getByRole("button", { name: projectSignInWords(GITEA.name), exact: true }));
    const form = section.locator("[data-forge-key-form]");
    const address = form.getByLabel(FORGE_SECTION_WORDS.address);
    const key = form.getByLabel(FORGE_SECTION_WORDS.key);
    const status = form.getByRole("status");
    const host = gt.GITEA_STUB_HOST;
    await address.fill(host);
    // e2e-typed-words: permissions typed from Gitea's application page, independent of the formatter.
    await expect(form.locator("[data-forge-key-scopes]")).toHaveText(
      "Tick these permissions on the token: read:user, read:repository, write:repository.",
    );
    await enter(form.getByRole("button", { name: `Make a key on ${host}` }));
    const opened = () =>
      launched.app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);
    await expect.poll(opened).toEqual([`https://${host}/user/settings/applications`]);
    if (evidence) await regionShot(form, join(evidence, "key-form-after.png"));
    if (hero) {
      await win(1000);
      const anchors = [
        section.getByText("Where your projects live", { exact: true }),
        section.locator('[data-connect-chips="foot"]'),
      ];
      await heroShot(launched.app, page, { region: form, anchors, name: "gitea-sign-in" });
      await win(1280);
    }

    await key.fill(gt.GITEA_STUB_KEY);
    await address.fill("github.com");
    await enter(key);
    // e2e-typed-words: refusal typed from the ask rather than the composer.
    await expect(status).toHaveText("github.com signs in with its own button above.");
    await address.fill(`http://${host}`);
    await expect(form.getByRole("button", { name: /^Make a key on / })).toBeDisabled();
    for (const bad of [`http://${host}`, `https://${host}:8443`]) {
      await address.fill(bad);
      await key.fill(gt.GITEA_STUB_KEY);
      await enter(key);
      await expect(status).toHaveText(ADDRESS_PROBLEM);
    }
    await address.fill(host);
    expect(stub.requests()).toEqual([]);

    await key.fill("0000refused0000token0000");
    await enter(key);
    // e2e-typed-words: refusal typed from the ask rather than the composer.
    await expect(status).toHaveText(
      `${host} did not accept that key. Make a new one and try again.`,
    );
    expect(existsSync(join(userDataDir, "forges", host))).toBe(false);
    await key.fill(gt.GITEA_STUB_KEY);
    await enter(key);
    await expect(form).toHaveCount(0);
    const listForges = () => page.evaluate(() => window.infinitary.forges.list());
    const signIn = { host, login: gt.GITEA_STUB_LOGIN, state: "ok", server: GITEA };
    await expect.poll(listForges).toMatchObject({ signIns: [signIn] });
    const listInts = () => page.evaluate(() => window.infinitary.integrations.list());
    const health = readFileSync(join(userDataDir, "forges", "health.log"), "utf8");
    const dumps = [JSON.stringify(await listForges()), JSON.stringify(await listInts()), health];
    for (const text of dumps) expect(text).not.toContain(gt.GITEA_STUB_KEY);
    const giteaRow = section.locator('[data-integration-row^="gitea-"]');
    await expect(giteaRow).toContainText(gt.GITEA_STUB_LOGIN);
    if (evidence) await regionShot(section, join(evidence, "integrations-after.png"));

    await tab("Projects");
    const add = page.locator("[data-add-project]");
    const folderRow = add.locator('[data-setting="projects-folder"]');
    if (evidence) await regionShotAbove(add, folderRow, join(evidence, "add-project-after.png"));
    await enter(add.getByRole("button", { name: `${host} repo`, exact: true }));
    for (const name of ["synth-org/org-repo", "synth-owner/secret-notes", gt.GITEA_STUB_PROJECT])
      await expect(add.getByText(name, { exact: false })).toBeVisible();
    if (evidence) await regionShotAbove(add, folderRow, join(evidence, "projects-after.png"));
    const row = add
      .locator("div", { has: page.getByText(gt.GITEA_STUB_PROJECT, { exact: false }) })
      .last();
    await enter(row.getByRole("button", { name: "Add", exact: true }));
    await expect(page.locator("[data-repository-notice]")).toContainText("Added field-notes.");
    const repos = await page.evaluate(() => window.infinitary.repos.list());
    const project = repos.find((e) => e.name === "field-notes");
    expect(project).toMatchObject({
      setupKind: "clone",
      origin,
      host: { kind: "gitea", name: host },
    });
    if (!project) throw new Error("The cloned project is missing");
    const head = (dir: string) => git(["-C", dir, "rev-parse", "HEAD"]);
    expect(head(project.path)).toBe(head(source));
    expect(stub.requests()).toEqual(
      expect.arrayContaining(["GET /api/v1/version", "GET /api/v1/user", "GET /api/v1/user/repos"]),
    );

    const signInAgain = forgeSignInTitle(host);
    stub.revokeFirstKey();
    await enter(btn("Back"));
    await page.evaluate((h) => window.infinitary.forges.projects(h).catch(() => []), host);
    await expect(shownCard(page, signInAgain)).toBeVisible({ timeout: 30_000 });
    await expect(cardBody(page, signInAgain).locator("p").first()).toHaveText(
      forgeRefusedText(host),
    );
    await enter(btn("Settings"));
    await tab("Integrations");
    await expect(giteaRow).toHaveAttribute("data-integration-state", "needs_reauth");
    await enter(giteaRow.getByRole("button", { name: "Sign in again" }));
    await expect(address).toHaveValue(host);
    await key.fill(gt.GITEA_STUB_NEW_KEY);
    await enter(key);
    await expect(giteaRow).toHaveAttribute("data-integration-state", "ok");
    await page.keyboard.press("Escape");
    await expectNoCard(page, signInAgain);
  } finally {
    await launched.close();
    await stub.close();
  }
});
