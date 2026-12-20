import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { TaskDetail } from "@shared/tasks";
import { BROWSER_SIGN_IN_STEP } from "../../src/core/pi/cardTool";
import { DECLINE_LABEL } from "../../src/shared/cardLeave";
import {
  ASK_EACH_TIME_LABEL,
  RETURN_CONTROL_LABEL,
  SIGN_IN_MYSELF_LABEL,
  savedSignInLabel,
  signInRuleLegend,
} from "../../src/shared/taskBrowser";
import { TASK_TITLE_MAX } from "../../src/shared/taskTitle";
import { MOCK_LEAVE_WAITING } from "./browserScript";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  PROGRAM_SIGN_IN_ASKED,
  PROGRAM_SIGN_IN_MARKER,
  PROGRAM_SIGN_IN_ON,
  programSignIn,
  programSignInCard,
} from "./scenarios/programSignIn";
import { showCard, shownCard } from "./stack";
import {
  canvasReading,
  clickOnPage,
  closeSite,
  onPage,
  typeOnPage,
  browserView as view,
} from "./taskBrowser";

/**
 * A program on this computer signed in through a task's browser
 * (docs/task-browser.md, "Signing in"): the crewmate opens the provider's
 * authorize address, or the program's launcher, which sends the page on to
 * it; the provider keeps the pending request in that browser's cookies and
 * shows its bare sign-in page, and the captain signs in there after Take
 * control moved the page into the kept profile. Signing in ends at the
 * program's own return address with its code, as an OAuth sign-in that
 * returns to a localhost address does for a command-line tool. A provider
 * sign-in kept for later tasks then finishes a later request begun at the
 * provider on one click, while one begun at the program's launcher, a site
 * that sign-in does not cover, offers no kept sign-in, and its card's own
 * sign-in button, which takes control, finishes it. Each visit to the
 * launcher starts a request with a state of its own, so the program's code
 * shows which visit the provider answered.
 *
 * The provider is on 127.0.0.1 and the launcher and program on localhost:
 * a task's browser judges sites by name, never by port, so these are two
 * sites, as a provider elsewhere and a program here are.
 */

let launched: LaunchedApp;

test.beforeAll(async () => {
  launched = await launchApp({ withMockProvider: true, scenarios: [programSignIn] });
});

test.afterAll(async () => {
  await launched.close();
});

function cookiesOf(request: IncomingMessage): Map<string, string> {
  return new Map(
    (request.headers.cookie ?? "")
      .split(/;\s*/)
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), decodeURIComponent(pair.slice(at + 1))] as const;
      }),
  );
}

const pageOf = (title: string, body: string): string =>
  `<!doctype html><html><head><title>${title}</title><style>body { font: 18px sans-serif; margin: 32px; } input, button { font: inherit; margin: 8px 0; }</style></head><body>${body}</body></html>`;

/**
 * A task's record by the start of its title, other than the tasks in
 * `earlier`, or nothing before it is filed: a title keeps only the start of
 * the brief's words, which two briefs may share.
 */
function detailStarting(start: string, earlier: string[]): Promise<TaskDetail | null> {
  return launched.page.evaluate(
    async ({ wanted, skip }) => {
      const row = (await window.infinitary.tasks.board()).tasks.find(
        (task) => task.title.startsWith(wanted) && !skip.includes(task.id),
      );
      return row ? window.infinitary.tasks.detail(row.id) : null;
    },
    { wanted: start, skip: earlier },
  );
}

/** A sign-in request's card actions, as the card stack holds them. */
async function actionsOf(taskId: string, title: string) {
  const card = (await launched.page.evaluate(() => window.infinitary.cards.list())).find(
    (one) => one.title === title && one.taskId === taskId,
  );
  return card?.actions.map((action) => ({
    label: action.label,
    default: action.default === true,
    savedSignIn: action.effect?.kind === "open" && action.effect.savedSignIn === true,
  }));
}

test("a program's sign-in ends at the program's return address, begun at the provider, at its launcher and through a kept provider sign-in", async () => {
  test.setTimeout(300_000);
  const { page, app } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const returns: { code: string | null; state: string | null }[] = [];
  // The provider's sign-ins in force: raising it ends every earlier one, as a
  // session that expires does.
  let generation = 1;
  const program = createServer((request, response) => {
    const at = new URL(request.url ?? "/", "http://localhost");
    if (at.pathname === "/auth/callback") {
      returns.push({ code: at.searchParams.get("code"), state: at.searchParams.get("state") });
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      pageOf(
        "Program",
        // Large enough to read in the view's picture, which draws the whole page small.
        '<div style="font-size: 48px; text-align: center; margin-top: 160px"><h1 id="state" style="font-size: 72px">The program is signed in</h1><p>You can close this page and go back to the program.</p></div>',
      ),
    );
  });
  const provider = createServer((request, response) => {
    const at = new URL(request.url ?? "/", "http://127.0.0.1");
    const cookies = cookiesOf(request);
    const signedIn = cookies.get("session") === `s3ssion-${generation}`;
    if (at.pathname === "/oauth/authorize") {
      const redirect = at.searchParams.get("redirect_uri");
      const state = at.searchParams.get("state");
      if (signedIn) {
        response.writeHead(302, { location: `${redirect}?code=c0de&state=${state}` });
      } else {
        const pending = JSON.stringify({ redirect, state });
        response.writeHead(302, {
          location: "/log-in",
          "set-cookie": `pending=${encodeURIComponent(pending)}; Path=/; HttpOnly; SameSite=Lax`,
        });
      }
      response.end();
      return;
    }
    if (at.pathname === "/log-in" && request.method === "POST") {
      const pending = cookies.get("pending");
      const { redirect, state } = pending
        ? (JSON.parse(pending) as { redirect: string; state: string })
        : { redirect: undefined, state: undefined };
      response.writeHead(302, {
        location: redirect ? `${redirect}?code=c0de&state=${state}` : "/home",
        "set-cookie": [
          `session=s3ssion-${generation}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
          "pending=; Path=/; Max-Age=0",
        ],
      });
      response.end();
      return;
    }
    if (at.pathname === "/log-in" && signedIn) {
      response.writeHead(302, { location: "/home" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      at.pathname === "/home"
        ? pageOf(
            "Provider",
            '<h1 id="state">Signed in to the provider. No program is waiting.</h1>',
          )
        : pageOf(
            "Sign in",
            '<h1 id="state">Sign in</h1><form method="post" action="/log-in"><p><label>Email <input id="email" name="email" type="email"></label></p><p><button id="continue">Continue</button></p></form>',
          ),
    );
  });
  await new Promise<void>((resolve) => program.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const programUrl = `http://localhost:${(program.address() as AddressInfo).port}`;
  const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const providerSite = new URL(providerUrl).host;
  const callback = `${programUrl}/auth/callback`;
  const authorize = (state: string) =>
    `${providerUrl}/oauth/authorize?response_type=code&client_id=app_program&redirect_uri=${encodeURIComponent(callback)}&state=${state}`;
  // The program's own launch address, which sends the browser on to the provider
  // with a new state on each visit, as a program starting a sign-in again does.
  const launches = new Map<string, number>();
  const launcher = createServer((request, response) => {
    const name = new URL(request.url ?? "/", "http://localhost").pathname.slice(1);
    const visit = (launches.get(name) ?? 0) + 1;
    launches.set(name, visit);
    response.writeHead(302, { location: authorize(`from-${name}-${visit}`) });
    response.end();
  });
  await new Promise<void>((resolve) => launcher.listen(0, "127.0.0.1", resolve));
  const launcherUrl = `http://localhost:${(launcher.address() as AddressInfo).port}`;

  const filed: string[] = [];
  /** File a task whose crewmate opens `url` and asks the captain to sign in at the provider. */
  const askToSignIn = async (url: string): Promise<TaskDetail> => {
    await promptInput(page).fill(
      `${SPAWN_PROMPT_MARKER} ${PROGRAM_SIGN_IN_MARKER}${url}${PROGRAM_SIGN_IN_ON}${providerSite}`,
    );
    await promptInput(page).press("Enter");
    const start = `${PROGRAM_SIGN_IN_MARKER}${url}`.slice(0, TASK_TITLE_MAX);
    await expect
      .poll(async () => (await detailStarting(start, filed))?.outcome ?? "", { timeout: 90_000 })
      .toContain(PROGRAM_SIGN_IN_ASKED);
    const task = (await detailStarting(start, filed)) as TaskDetail;
    filed.push(task.id);
    return task;
  };
  const browserOf = async (task: TaskDetail) =>
    (await page.evaluate((id) => window.infinitary.tasks.detail(id), task.id))?.browser;
  const takeControl = async (task: TaskDetail, card: string): Promise<void> => {
    await showCard(page, card);
    await shownCard(page, card).getByRole("button", { name: BROWSER_SIGN_IN_STEP }).click();
    await expect(view(page, task.id)).toHaveAttribute("data-browser-state", "captain", {
      timeout: 30_000,
    });
    await expect.poll(() => browserOf(task)).toMatchObject({ kept: true });
  };
  const stop = async (task: TaskDetail): Promise<void> => {
    expect(await page.evaluate((id) => window.infinitary.browser.stop(id), task.id)).toEqual({
      ok: true,
    });
    await expect.poll(async () => (await browserOf(task))?.state).toBe("stopped");
  };
  const returnedTo = () => onPage(app, `${callback}?`, "location.search");
  /**
   * The captain takes control from the request card and signs in on the
   * provider's page; the path where signing in ended, the program's return
   * address or the provider's own home.
   */
  const signInByHand = async (
    task: TaskDetail,
    card: string,
    pictures: string,
    hero = false,
  ): Promise<unknown> => {
    await takeControl(task, card);
    await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(0);
    await typeOnPage(app, page, task.id, `${providerUrl}/log-in`, "email", "sam@example.com");
    if (evidence) await regionShot(view(page, task.id), join(evidence, `${pictures}-page.png`));
    const drawn = (await canvasReading(page)).frames;
    await clickOnPage(app, page, task.id, `${providerUrl}/log-in`, "continue");
    const ended = () =>
      Promise.all([
        onPage(app, `${programUrl}/`, "location.pathname"),
        onPage(app, `${providerUrl}/home`, "location.pathname"),
      ]).then(([atProgram, atHome]) => atProgram ?? atHome);
    await expect.poll(ended, { timeout: 30_000 }).not.toBeNull();
    await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(drawn);
    if (evidence) {
      await regionShot(view(page, task.id), join(evidence, `${pictures}-ended.png`));
      // The release note's hero pair: signing in ended at the program's own page.
      if (hero)
        await heroShot(app, page, {
          region: view(page, task.id),
          name: "program-sign-in-starts-again",
        });
    }
    return ended();
  };
  const asked = [
    { label: MOCK_LEAVE_WAITING, default: false, savedSignIn: false },
    { label: BROWSER_SIGN_IN_STEP, default: true, savedSignIn: false },
    { label: DECLINE_LABEL, default: false, savedSignIn: false }, // The app's Decline (INF-3108).
  ];
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });

    await test.step("begun at the provider's authorize address with nothing kept, Take control starts the sign-in again and signing in returns to the program", async () => {
      const url = authorize("at-provider");
      const card = programSignInCard(url);
      const task = await askToSignIn(url);
      expect(await actionsOf(task.id, card)).toEqual(asked);
      expect(await signInByHand(task, card, "program-sign-in-authorize")).toBe("/auth/callback");
      expect(returns).toEqual([{ code: "c0de", state: "at-provider" }]);
      await stop(task);
      generation += 1;
    });

    await test.step("begun at the program's launcher with no sign-in in force, Take control visits the launcher again and signing in returns that second request to the program", async () => {
      const url = `${launcherUrl}/login`;
      const card = programSignInCard(url);
      const task = await askToSignIn(url);
      expect(await actionsOf(task.id, card)).toEqual(asked);
      expect(await signInByHand(task, card, "program-sign-in", true)).toBe("/auth/callback");
      expect(returns).toEqual([
        { code: "c0de", state: "at-provider" },
        { code: "c0de", state: "from-login-2" },
      ]);
      await stop(task);
    });

    await test.step("a later sign-in at the provider is kept for later tasks on Return control", async () => {
      const url = `${providerUrl}/log-in`;
      const card = programSignInCard(url);
      const task = await askToSignIn(url);
      await takeControl(task, card);
      // The kept profile holds the sign-in the launcher's journey made there.
      await expect
        .poll(() =>
          onPage(app, `${providerUrl}/home`, "document.getElementById('state').textContent"),
        )
        .toBe("Signed in to the provider. No program is waiting.");
      await view(page, task.id)
        .locator("[data-browser-sharing]")
        .getByRole("group", { name: signInRuleLegend(providerSite) })
        .getByRole("radio", { name: ASK_EACH_TIME_LABEL })
        .check();
      await view(page, task.id)
        .locator("[data-browser-control-button]")
        .getByRole("button", { name: RETURN_CONTROL_LABEL })
        .click();
      await expect
        .poll(async () =>
          (await page.evaluate(() => window.infinitary.browser.signIns())).signIns.map(
            (one) => one.site,
          ),
        )
        .toEqual([providerSite]);
      await stop(task);
    });

    await test.step("a request begun at the provider's authorize address offers the kept sign-in, whose click returns the program its code", async () => {
      const url = authorize("kept-grant");
      const card = programSignInCard(url);
      const task = await askToSignIn(url);
      expect(await actionsOf(task.id, card)).toEqual([
        { label: MOCK_LEAVE_WAITING, default: false, savedSignIn: false },
        { label: SIGN_IN_MYSELF_LABEL, default: false, savedSignIn: false },
        { label: savedSignInLabel(providerSite), default: true, savedSignIn: true },
        { label: DECLINE_LABEL, default: false, savedSignIn: false },
      ]);
      await showCard(page, card);
      await shownCard(page, card)
        .getByRole("button", { name: savedSignInLabel(providerSite) })
        .click();
      await expect.poll(returnedTo, { timeout: 30_000 }).toBe("?code=c0de&state=kept-grant");
      expect(returns).toEqual([
        { code: "c0de", state: "at-provider" },
        { code: "c0de", state: "from-login-2" },
        { code: "c0de", state: "kept-grant" },
      ]);
      // The program's address is no site the task may use in the kept profile:
      // the browser went on to it in an empty context of its own.
      const browser = await browserOf(task);
      expect(browser).toMatchObject({ saved: [providerSite] });
      expect(browser).not.toHaveProperty("kept");
      await stop(task);
    });

    await test.step("a request begun at the program's launcher offers no kept sign-in, and its card's sign-in button visits the launcher again and returns that second request to the program", async () => {
      const url = `${launcherUrl}/start`;
      const card = programSignInCard(url);
      const task = await askToSignIn(url);
      expect(await actionsOf(task.id, card)).toEqual(asked);
      await takeControl(task, card);
      // The kept profile is already signed in at the provider: no form to fill.
      await expect.poll(returnedTo, { timeout: 30_000 }).toBe("?code=c0de&state=from-start-2");
      expect(returns).toEqual([
        { code: "c0de", state: "at-provider" },
        { code: "c0de", state: "from-login-2" },
        { code: "c0de", state: "kept-grant" },
        { code: "c0de", state: "from-start-2" },
      ]);
      if (evidence)
        await regionShot(view(page, task.id), join(evidence, "program-sign-in-launcher-kept.png"));
      await stop(task);
    });
  } finally {
    await closeSite(launcher);
    await closeSite(provider);
    await closeSite(program);
  }
});
