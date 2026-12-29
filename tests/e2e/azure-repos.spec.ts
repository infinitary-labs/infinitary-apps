import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  AZURE,
  FORGE_SECTION_WORDS,
  forgeKeyProblemText,
  forgeKeyScopesText,
} from "../../src/shared/forges";
import { cleanGitEnv, type GitHttpHost, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import {
  AZURE_HOST,
  AZURE_KEY,
  AZURE_LOGIN,
  AZURE_PROJECTS,
  type AzureStub,
  seedAzureSignIn,
  startAzureStub,
} from "./azureReposStub";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { reportLine, taskKey } from "./rails";
import {
  CREW_GIT_ROUTE_MARKER,
  CREW_GIT_ROUTE_REPORT,
  crewGitRoute,
} from "./scenarios/crewGitRoute";
import { pressKey } from "./windowKeys";

/**
 * Azure Repos, part 1 (`docs/forge.md`, "Azure DevOps sign-in and projects"),
 * for the contribution answering issue 408: the person signs in to one
 * Azure DevOps organization with a personal access token through Settings,
 * where a key the organization refuses, or an address that is not an
 * organization, is kept nowhere; Add project lists the organization's
 * repositories across its projects; and a crewmate's git for a
 * `dev.azure.com/<org>` address reaches the organization only through the
 * app's git endpoint, which sends the app's sign-in. The organization is a
 * local stand-in (`./azureReposStub.ts`) and its git host a local
 * `git http-backend`; nothing reaches dev.azure.com.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanGitEnv() }).trim();

let stub: AzureStub | undefined;
let host: GitHttpHost | undefined;

test.afterEach(async () => {
  await stub?.close();
  await host?.close();
  stub = host = undefined;
});

test("signs in to an Azure DevOps organization with a personal access token and lists its repositories across projects", async () => {
  stub = await startAzureStub();
  const userDataDir = scratchDir("fm-azure-data-");
  const launched = await launchApp({
    homeDir: scratchDir("fm-azure-home-"),
    userDataDir,
    withMockProvider: true,
    env: stub.env,
  });
  const evidence = process.env.INFINITARY_AZURE_PICTURES;
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 800 });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await pressKey(page.getByRole("tab", { name: "Integrations", exact: true }), "Enter");
    const section = page.locator("[data-integrations]");
    if (evidence)
      await regionShot(
        section.locator("[data-connect-chips]").first(),
        join(evidence, "after-chips.png"),
      );
    await pressKey(
      section.locator("[data-connect-chips]").getByRole("button", { name: AZURE.name }),
      "Enter",
    );
    const form = section.locator("[data-forge-key-form]");
    const address = form.getByLabel(FORGE_SECTION_WORDS.address);
    const key = form.getByLabel(FORGE_SECTION_WORDS.key);
    await address.fill("https://dev.azure.com/contoso/Platform/_git/api");
    await expect(form.locator("[data-forge-key-scopes]")).toHaveText(
      forgeKeyScopesText("azure", AZURE_HOST) ?? "",
    );
    // A key the organization does not hold is refused, and nothing is kept.
    await key.fill("z".repeat(52));
    if (evidence) await regionShot(form, join(evidence, "after-key-form.png"));
    await pressKey(key, "Enter");
    await expect(form.getByRole("status")).toHaveText(
      forgeKeyProblemText("refused", AZURE_HOST, AZURE),
    );
    // An organization the server does not know is not Azure DevOps's.
    await address.fill("dev.azure.com/fabrikam");
    await key.fill(AZURE_KEY);
    await pressKey(key, "Enter");
    await expect(form.getByRole("status")).toHaveText(
      forgeKeyProblemText("not-server", "fabrikam.visualstudio.com", AZURE),
    );
    expect(existsSync(join(userDataDir, "forges", AZURE_HOST))).toBe(false);
    await address.fill("dev.azure.com/contoso");
    await key.fill(AZURE_KEY);
    await pressKey(key, "Enter");
    await expect(form).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.infinitary.forges.list()))
      .toMatchObject({ signIns: [{ host: AZURE_HOST, login: AZURE_LOGIN, state: "ok" }] });
    const kept = JSON.parse(
      readFileSync(join(userDataDir, "forges", AZURE_HOST, "sign-in.json"), "utf8"),
    ) as { kind?: string };
    expect(kept.kind).toBe("azure");
    expect(
      JSON.stringify(await page.evaluate(() => window.infinitary.forges.list())),
    ).not.toContain(AZURE_KEY);
    expect(readFileSync(join(userDataDir, "forges", "health.log"), "utf8")).not.toContain(
      AZURE_KEY,
    );
    // Add project lists every project's repositories, with the organization's own address for each.
    const listing = await page.evaluate(
      (target) => window.infinitary.forges.projects(target),
      AZURE_HOST,
    );
    expect(listing.complete).toBe(true);
    expect(listing.projects.map((project) => project.fullName)).toEqual(
      Object.entries(AZURE_PROJECTS).flatMap(([project, names]) =>
        names.map((name) => `${project}/${name}`),
      ),
    );
    expect(listing.projects.at(-1)?.cloneUrl).toBe(
      "https://dev.azure.com/contoso/Web%20Site/_git/site",
    );
    if (evidence)
      await regionShot(
        section.locator(`[data-forge-row="${AZURE_HOST}"]`),
        join(evidence, "after-row.png"),
      );
  } finally {
    await launched.close();
  }
});

test("a crewmate's git reaches an Azure Repos address only through the app, which sends the organization's key", async () => {
  test.setTimeout(120_000);
  const root = scratchDir("infinitary-azure-git-host-");
  const bare = join(root, "Platform", "_git", "api");
  const seed = join(root, "seed");
  mkdirSync(join(root, "Platform", "_git"), { recursive: true });
  execFileSync("git", ["init", "-q", "--initial-branch=main", seed], { env: cleanGitEnv() });
  git(
    seed,
    "-c",
    "user.name=Seed",
    "-c",
    "user.email=seed@localhost",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "seed",
  );
  execFileSync("git", ["clone", "-q", "--bare", seed, bare], { env: cleanGitEnv() });
  const mainBefore = git(bare, "rev-parse", "main");
  host = await startGitHttpHost((authorization) => {
    const decoded = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    return decoded.endsWith(`:${AZURE_KEY}`);
  });
  host.setRoot(root);
  stub = await startAzureStub();
  const userDataDir = scratchDir("infinitary-azure-git-");
  seedAzureSignIn(userDataDir);
  const out = join(scratchDir("infinitary-azure-git-out-"), "readings.txt");
  const app = await launchApp({
    withMockProvider: true,
    scenarios: [crewGitRoute(out, "https://contoso@dev.azure.com/contoso/Platform/_git/api")],
    userDataDir,
    env: { ...stub.env, INFINITARY_GIT_UPSTREAM_URL: host.origin },
  });
  try {
    const input = promptInput(app.page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CREW_GIT_ROUTE_MARKER}`);
    await input.press("Enter");
    const key = await taskKey(app.page, CREW_GIT_ROUTE_MARKER);
    await expect(reportLine(app.page, key).filter({ hasText: CREW_GIT_ROUTE_REPORT })).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await app.close();
  }
  const readings = readFileSync(out, "utf8");
  expect(readings).not.toContain(AZURE_KEY);
  const routed = /== routed\n(.*)\n/.exec(readings)?.[1];
  expect(routed).toMatch(
    /^http:\/\/127\.0\.0\.1:\d+\/forge\/contoso\.visualstudio\.com\/Platform\/_git\/api$/,
  );
  expect(readings).toContain(`${mainBefore}\trefs/heads/main`);
  expect(readings).toContain("* [new branch]      HEAD -> inf/journey-push");
  expect(git(bare, "rev-parse", "main")).toBe(mainBefore);
  expect(git(bare, "rev-parse", "--verify", "refs/heads/inf/journey-push")).toMatch(
    /^[0-9a-f]{40}$/,
  );
  // The organization's host answered every request it did not refuse with the app's key.
  const answered = host.seen.filter((exchange) => exchange.status !== 401);
  expect(answered.length).toBeGreaterThan(0);
  expect(answered.every((exchange) => exchange.url.startsWith("/Platform/_git/api/"))).toBe(true);
});
