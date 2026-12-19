import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { TaskDetail } from "@shared/tasks";
import { BROWSER_SIGN_IN_STEP } from "../../src/core/pi/cardTool";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  PROGRAM_SIGN_IN_ASKED,
  PROGRAM_SIGN_IN_CARD,
  PROGRAM_SIGN_IN_MARKER,
  programSignIn,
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
 * (docs/task-browser.md, "Signed-in sites"): the crewmate opens the
 * program's authorize address, the provider keeps the pending request in
 * that browser's cookies and shows its bare sign-in page, and the captain
 * signs in there after Take control moved the page into the kept profile.
 * Signing in ends at the program's own return address with its code, as an
 * OAuth sign-in that returns to a localhost address does for Codex.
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

test("a program's sign-in started by the crewmate ends at the program's return address after the captain takes control", async () => {
  test.setTimeout(180_000);
  const { page, app } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const returns: { code: string | null; state: string | null }[] = [];
  const program = createServer((request, response) => {
    const at = new URL(request.url ?? "/", "http://127.0.0.1");
    if (at.pathname === "/auth/callback") {
      returns.push({ code: at.searchParams.get("code"), state: at.searchParams.get("state") });
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(pageOf("Program", '<h1 id="state">The program is signed in</h1>'));
  });
  const provider = createServer((request, response) => {
    const at = new URL(request.url ?? "/", "http://127.0.0.1");
    if (at.pathname === "/oauth/authorize") {
      const pending = JSON.stringify({
        redirect: at.searchParams.get("redirect_uri"),
        state: at.searchParams.get("state"),
      });
      response.writeHead(302, {
        location: "/log-in",
        "set-cookie": `pending=${encodeURIComponent(pending)}; Path=/; HttpOnly; SameSite=Lax`,
      });
      response.end();
      return;
    }
    if (at.pathname === "/log-in" && request.method === "POST") {
      const pending = cookiesOf(request).get("pending");
      const { redirect, state } = pending
        ? (JSON.parse(pending) as { redirect: string; state: string })
        : { redirect: undefined, state: undefined };
      response.writeHead(302, {
        location: redirect ? `${redirect}?code=c0de&state=${state}` : "/home",
      });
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
  const programUrl = `http://127.0.0.1:${(program.address() as AddressInfo).port}`;
  const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const authorize = `${providerUrl}/oauth/authorize?response_type=code&client_id=app_program&redirect_uri=${encodeURIComponent(`${programUrl}/auth/callback`)}&state=st4te`;
  const title = `${PROGRAM_SIGN_IN_MARKER}${authorize}`;
  // The task's title keeps only the start of the brief's words.
  const detail = (): Promise<TaskDetail | null> =>
    page.evaluate(async (start) => {
      const row = (await window.infinitary.tasks.board()).tasks.find((task) =>
        task.title.startsWith(start),
      );
      return row ? window.infinitary.tasks.detail(row.id) : null;
    }, `${PROGRAM_SIGN_IN_MARKER}${providerUrl}/`);
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await promptInput(page).press("Enter");
    await expect
      .poll(async () => (await detail())?.outcome ?? "", { timeout: 90_000 })
      .toContain(PROGRAM_SIGN_IN_ASKED);
    const task = (await detail()) as TaskDetail;

    await showCard(page, PROGRAM_SIGN_IN_CARD);
    await shownCard(page, PROGRAM_SIGN_IN_CARD)
      .getByRole("button", { name: BROWSER_SIGN_IN_STEP })
      .click();
    await expect(view(page, task.id)).toHaveAttribute("data-browser-state", "captain", {
      timeout: 30_000,
    });
    await expect.poll(async () => (await detail())?.browser).toMatchObject({ kept: true });
    await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(0);

    await typeOnPage(app, page, task.id, `${providerUrl}/log-in`, "email", "sam@example.com");
    if (evidence) await regionShot(view(page, task.id), join(evidence, "program-sign-in-page.png"));
    const drawn = (await canvasReading(page)).frames;
    await clickOnPage(app, page, task.id, `${providerUrl}/log-in`, "continue");
    // Where signing in ended: the program's return address, or the provider's own home.
    const ended = () =>
      Promise.all([
        onPage(app, `${programUrl}/`, "location.pathname"),
        onPage(app, `${providerUrl}/home`, "location.pathname"),
      ]).then(([atProgram, atHome]) => atProgram ?? atHome);
    await expect.poll(ended, { timeout: 30_000 }).not.toBeNull();
    await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(drawn);
    if (evidence)
      await regionShot(view(page, task.id), join(evidence, "program-sign-in-ended.png"));
    expect(await ended()).toBe("/auth/callback");
    expect(returns).toEqual([{ code: "c0de", state: "st4te" }]);
  } finally {
    await closeSite(provider);
    await closeSite(program);
  }
});
