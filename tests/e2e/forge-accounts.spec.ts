import { expect, test } from "@playwright/test";
import {
  arrangeSignin,
  codeOf,
  openIntegrations,
  openProjects,
  section,
} from "./forgeSigninFixtures";
import { type GitHubStub, STUB_LOGIN } from "./githubStub";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { openProject } from "./projects";
import { forgeSignin } from "./scenarios/forgeSignin";
import { focusOn } from "./windowKeys";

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

let launched: LaunchedApp;
let github: GitHubStub;
let stop: (() => Promise<void>) | undefined;

test.afterEach(async () => {
  await stop?.();
  stop = undefined;
});

const repoAccounts = (page: LaunchedApp["page"]) =>
  page.evaluate(async () => (await window.infinitary.forges.list()).repoAccounts?.["github.com"]);

test("a second GitHub account is added in Integrations, each repository acts as the account that can push to it, and Projects changes it", async () => {
  ({ launched, github } = await arrangeSignin({ signedIn: true, owner: "team" }, [forgeSignin]));
  stop = async () => {
    await launched.close();
    await github.close();
  };
  const { page } = launched;
  // Tall enough that each whole region fits, as the pictures need.
  await resizeWindow(launched.app, page, { width: 1280, height: 1400 });
  github.setLogin(SECOND_TOKEN, SECOND_LOGIN);
  // Only the second account can push to meterlab; the default pushes nowhere it is not asked.
  github.setPushers("team/meterlab", [SECOND_LOGIN]);

  await openIntegrations(page);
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
  await openProjects(page);
  const settings = await openProject(page, "repo-meterlab");
  const choice = settings.locator("[data-repo-account]");
  await expect(choice).toHaveValue(SECOND_LOGIN);
  await regionShot(choice, test.info().outputPath("accounts-project-select.png"));

  // A person can pick another account for it, by keyboard as by pointer.
  await focusOn(choice);
  await choice.selectOption(STUB_LOGIN);
  await expect.poll(() => repoAccounts(page)).toMatchObject({ "team/meterlab": STUB_LOGIN });
  await expect(choice).toHaveValue(STUB_LOGIN);
});
