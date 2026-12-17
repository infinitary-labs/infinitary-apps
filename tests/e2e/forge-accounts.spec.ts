import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATIONS_WORDS } from "../../src/shared/integrations";
import { arrangeSignin, codeOf, openProjects, section, send } from "./forgeSigninFixtures";
import { type GitHubStub, STUB_LOGIN } from "./githubStub";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { openProject } from "./projects";
import { forgeSignin } from "./scenarios/forgeSignin";
import {
  GITHUB_CHANGE_PROMPT_MARKER,
  githubChange,
  MOCK_GITHUB_CHANGE_CARD_TITLE,
} from "./scenarios/githubChange";
import { shownCard } from "./stack";

/**
 * Outside issue 585, `docs/forge.md`, "Several accounts on a host": a person
 * with two GitHub accounts adds the second one in Settings -> Integrations,
 * and each repository acts as the account that can push to it, which
 * Settings -> Projects shows and changes. GitHub is the local stand-in; the
 * second account is a second sign-in code the stand-in approves with another
 * person's token, and it lets only that person push to one repository.
 */

const SECOND_TOKEN = "gho_e2e_second_account";
const SECOND_LOGIN = "side-gig";
const SECOND_NAME = "Side Gig";
const SECOND_EMAIL = "side@example.test";

let launched: LaunchedApp;
let github: GitHubStub;
let bare = "";
let stop: (() => Promise<void>) | undefined;

test.afterEach(async () => {
  await stop?.();
  stop = undefined;
});

const repoAccounts = (page: LaunchedApp["page"]) =>
  page.evaluate(async () => (await window.infinitary.forges.list()).repoAccounts?.["github.com"]);

test("a second GitHub account is added in Integrations, each repository acts as the account that can push to it, and Projects changes it", async () => {
  ({ launched, github } = await arrangeSignin({ signedIn: true, owner: "team" }, [
    githubChange,
    forgeSignin,
  ]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  // Tall enough that each whole region fits, as the pictures need; a project's settings are taller than Integrations.
  const integrationsSize = { width: 1280, height: 1400 };
  const projectsSize = { width: 1280, height: 1500 };
  await resizeWindow(launched.app, page, projectsSize);
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);
  // Only the second account can push to meterlab; GitHub reports no push access for any other account.
  github.setPushers("team/meterlab", [SECOND_LOGIN]);

  // The project's settings as they stand with one account: the select is not drawn.
  await openProjects(page);
  const before = await openProject(page, "repo-meterlab");
  await expect(before.locator("[data-repo-account]")).toHaveCount(0);
  await regionShot(before, test.info().outputPath("projects-one-account.png"));

  await resizeWindow(launched.app, page, integrationsSize);
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  const forges = section(page);
  const add = page.getByRole("button", { name: "Add another GitHub account" });
  await expect(add).toBeVisible();
  await regionShot(forges, test.info().outputPath("accounts-one-account.png"));

  await add.click();
  await expect(codeOf(page)).toBeVisible();
  await regionShot(forges, test.info().outputPath("accounts-add-code-step.png"));
  github.device.approve(SECOND_TOKEN);

  const second = page.locator(`[data-forge-account="${SECOND_LOGIN}"]`);
  await expect(second).toContainText(SECOND_LOGIN, { timeout: 15_000 });
  await expect(page.locator("[data-forge-accounts-line]")).toContainText(STUB_LOGIN);
  await regionShot(forges, test.info().outputPath("accounts-two-accounts.png"));

  // The release note's hero pair, taken on request (docs/testing.md, "A hero picture").
  if (process.env.ACCOUNTS_HERO)
    await heroShot(launched.app, page, {
      name: "several-github-accounts",
      region: second,
      anchors: [
        page.locator('[data-forge-row="github.com"]'),
        page.locator("[data-forge-account-add]"),
      ],
    });

  // The app picked the account that can push, with no click.
  await expect
    .poll(() => repoAccounts(page), { timeout: 15_000 })
    .toMatchObject({
      "team/meterlab": SECOND_LOGIN,
    });

  await page.keyboard.press("Escape");

  // A crewmate's change in that repository is opened on GitHub as that account,
  // not as the default. The push itself goes to a local folder through git's insteadOf rule, so git's sign-in helper is not part of this journey (hostEnv.gitSignIn.test.ts covers it).
  await send(page, `${SPAWN_PROMPT_MARKER} meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`);
  await expect(shownCard(page, MOCK_GITHUB_CHANGE_CARD_TITLE)).toBeVisible({ timeout: 45_000 });
  expect(github.callers().filter((call) => /^POST \S+\/pulls as /.test(call))).toEqual([
    `POST /repos/team/meterlab/pulls as ${SECOND_LOGIN}`,
  ]);

  await resizeWindow(launched.app, page, projectsSize);
  await openProjects(page);
  const settings = await openProject(page, "repo-meterlab");
  const choice = settings.locator("[data-repo-account]");
  await expect(choice).toHaveValue(SECOND_LOGIN);
  await regionShot(settings, test.info().outputPath("projects-two-accounts.png"));
  await regionShot(choice, test.info().outputPath("accounts-project-select.png"));

  // A person can pick another account for it.
  await choice.selectOption(STUB_LOGIN);
  await expect.poll(() => repoAccounts(page)).toMatchObject({ "team/meterlab": STUB_LOGIN });
  await expect(choice).toHaveValue(STUB_LOGIN);

  // The second account's own Commits as is saved, it is signed out, and the same account signs in again.
  await resizeWindow(launched.app, page, integrationsSize);
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  const identity = second.locator("[data-commit-identity-form]");
  await second.locator("[data-commit-identity-change]").click();
  await identity.locator("input").nth(0).fill(SECOND_NAME);
  await identity.locator("input").nth(1).fill(SECOND_EMAIL);
  await identity.locator('button[type="submit"]').click();
  await expect(second.locator("[data-commit-identity-value]")).toHaveText(
    `${SECOND_NAME} <${SECOND_EMAIL}>`,
  );

  await second.locator("[data-forge-account-sign-out]").click();
  await expect(second).toHaveCount(0);
  await expect(page.locator("[data-forge-accounts-line]")).toHaveCount(0);

  await add.click();
  await expect(codeOf(page)).toBeVisible();
  github.device.approve(SECOND_TOKEN);
  await expect(second).toContainText(SECOND_LOGIN, { timeout: 15_000 });
});

test("a second GitHub account is made the default, and signing in again as a login the host holds is refused naming it", async () => {
  ({ launched, github } = await arrangeSignin({ signedIn: true, owner: "team" }, [
    githubChange,
    forgeSignin,
  ]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  const add = page.getByRole("button", { name: "Add another GitHub account" });
  await add.click();
  await expect(codeOf(page)).toBeVisible();
  github.device.approve(SECOND_TOKEN);
  const second = page.locator(`[data-forge-account="${SECOND_LOGIN}"]`);
  await expect(second).toContainText(SECOND_LOGIN, { timeout: 15_000 });

  // Make default swaps the rows: the first account is now the extra one.
  await second.locator("[data-forge-account-default]").click();
  const first = page.locator(`[data-forge-account="${STUB_LOGIN}"]`);
  await expect(first).toContainText(STUB_LOGIN, { timeout: 15_000 });
  await expect(second).toHaveCount(0);

  // The host now holds side-gig as its default, so another sign-in as that login is refused.
  await add.click();
  await expect(codeOf(page)).toBeVisible();
  github.device.approve(SECOND_TOKEN);
  await expect(
    page.getByText(m.settingsForgeAccountSame({ login: SECOND_LOGIN, host: "GitHub" })),
  ).toBeVisible({ timeout: 15_000 });
});

test("when a second GitHub account's sign-in stops being accepted, its own row asks to sign in again and the default's stays ok", async () => {
  ({ launched, github } = await arrangeSignin({ signedIn: true, owner: "team" }, [
    githubChange,
    forgeSignin,
  ]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  await page.getByRole("button", { name: "Add another GitHub account" }).click();
  await expect(codeOf(page)).toBeVisible();
  github.device.approve(SECOND_TOKEN);
  const second = page.locator(`[data-forge-account="${SECOND_LOGIN}"]`);
  await expect(second).toContainText(SECOND_LOGIN, { timeout: 15_000 });
  await expect(second.locator("[data-forge-account-sign-in-again]")).toHaveCount(0);

  // The stand-in stops accepting the token it issued last, which is the second account's.
  github.endAccess();
  await page.evaluate(() => window.infinitary.forges.changes());
  await expect(second.locator("[data-forge-account-sign-in-again]")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('[data-forge-row="github.com"]')).toHaveAttribute(
    "data-forge-state",
    "ok",
  );
});

/** The author of the commit on the branch the crewmate pushed to the repository's local stand-in remote. */
const pushedAuthor = () => {
  const branches = execFileSync(
    "git",
    ["-C", bare, "for-each-ref", "--format=%(refname:short)", "refs/heads"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter((name) => name && name !== "main");
  return execFileSync(
    "git",
    ["-C", bare, "log", "-1", "--format=%an <%ae>", branches[0] ?? "main"],
    {
      encoding: "utf8",
    },
  ).trim();
};

const addSecondAccount = async (page: LaunchedApp["page"]) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: INTEGRATIONS_WORDS.title }).click();
  await page.getByRole("button", { name: "Add another GitHub account" }).click();
  await expect(codeOf(page)).toBeVisible();
  github.device.approve(SECOND_TOKEN);
  const second = page.locator(`[data-forge-account="${SECOND_LOGIN}"]`);
  await expect(second).toContainText(SECOND_LOGIN, { timeout: 15_000 });
  return second;
};

test("a crewmate's commit in a repository of the second account is authored as that account's Commits as", async () => {
  ({ launched, github, bare } = await arrangeSignin({ signedIn: true, owner: "team" }, [
    githubChange,
    forgeSignin,
  ]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);
  github.setPushers("team/meterlab", [SECOND_LOGIN]);

  const second = await addSecondAccount(page);
  await expect
    .poll(() => repoAccounts(page), { timeout: 15_000 })
    .toMatchObject({ "team/meterlab": SECOND_LOGIN });
  const identity = second.locator("[data-commit-identity-form]");
  await second.locator("[data-commit-identity-change]").click();
  await identity.locator("input").nth(0).fill(SECOND_NAME);
  await identity.locator("input").nth(1).fill(SECOND_EMAIL);
  await identity.locator('button[type="submit"]').click();
  await expect(second.locator("[data-commit-identity-value]")).toHaveText(
    `${SECOND_NAME} <${SECOND_EMAIL}>`,
  );
  await page.keyboard.press("Escape");

  await send(page, `${SPAWN_PROMPT_MARKER} meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`);
  await expect(shownCard(page, MOCK_GITHUB_CHANGE_CARD_TITLE)).toBeVisible({ timeout: 45_000 });
  expect(pushedAuthor()).toBe(`${SECOND_NAME} <${SECOND_EMAIL}>`);
});

const readRefusedFor = async (status: 403 | 404) => {
  ({ launched, github } = await arrangeSignin({ signedIn: true, owner: "team" }, [
    githubChange,
    forgeSignin,
  ]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);
  // The default account can read the repository but not push; the second account's read is refused.
  github.setPushers("team/meterlab", [SECOND_LOGIN]);
  github.refuseReads("team/meterlab", [SECOND_LOGIN], status);

  await addSecondAccount(page);
  await expect
    .poll(() => github.callers(), { timeout: 15_000 })
    .toEqual(
      expect.arrayContaining([
        `GET /repos/team/meterlab as ${SECOND_LOGIN}`,
        `GET /repos/team/meterlab as ${STUB_LOGIN}`,
      ]),
    );
  return page;
};

test("a 403 from the second account's read of a repository chooses nothing: no account is saved, though the default can read", async () => {
  const page = await readRefusedFor(403);
  expect(await repoAccounts(page)).not.toHaveProperty(["team/meterlab"]);
});

test("a 404 from the second account's read of a repository means it has no access: the default that can read is chosen", async () => {
  const page = await readRefusedFor(404);
  await expect
    .poll(() => repoAccounts(page), { timeout: 15_000 })
    .toMatchObject({ "team/meterlab": STUB_LOGIN });
});
