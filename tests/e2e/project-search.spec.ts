import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchApp } from "./launch";
import { projectLine } from "./projects";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Issue #3631's ask: a search box for Settings → Projects, for a list too long
 * to read at a glance, that works from the keyboard. A person with a short
 * list sees no field; with a long one they type part of a repository's name or
 * of a project's task key, open the match, go back to the same words, and
 * clear them with Escape before a second Escape leaves Settings. The projects
 * are disposable repositories made in the launcher's private home.
 */
const NAMES = ["atlas", "beacon", "cedar", "delta", "ember", "fjord", "grove"];

test("a long project list is searched and opened by keys alone", async () => {
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    const add = (name: string, key?: string) =>
      page.evaluate(
        async (input) => (await window.infinitary.repos.setup({ kind: "init", ...input })).repo,
        { name, ...(key ? { key } : {}) },
      );
    for (const name of NAMES) await add(name);

    const openProjects = async () => {
      await pressWindowKey(app, ",", ["meta"]);
      const tab = page.locator('[role="tab"][id$="-tab-projects"]');
      await focusOn(tab);
      await pressKey(tab, "Enter");
      return tab;
    };
    const lines = page.locator("[data-project-line]");
    const search = page.getByRole("searchbox", { name: m.projectsPickerSearch(), exact: true });

    // Seven repositories and the personal workspace are eight lines: no field yet.
    let tab = await openProjects();
    await expect(lines).toHaveCount(8);
    await expect(search).toHaveCount(0);
    await pressKey(tab, "Escape");
    await expect(tab).toHaveCount(0);

    const harbor = await add("harbor-ledger", "HBL");
    tab = await openProjects();
    await expect(lines).toHaveCount(9);
    await focusOn(search);

    await typeInto(search, "LEDG");
    await expect(lines).toHaveCount(1);
    await expect(projectLine(page, harbor.id)).toBeVisible();
    await search.fill("");
    await typeInto(search, "hbl");
    await expect(lines).toHaveCount(1);

    // The one match is the field's next Tab stop.
    const line = projectLine(page, harbor.id).getByRole("button");
    await pressKey(search, "Tab");
    await expect(line).toBeFocused();
    await pressKey(line, "Enter");
    const back = page.locator("[data-project-back]");
    await expect(back).toBeFocused();
    await pressKey(back, "Enter");
    await expect(line).toBeFocused();
    await expect(search).toHaveValue("hbl");
    await expect(lines).toHaveCount(1);

    await search.fill("no such project");
    await expect(lines).toHaveCount(0);
    await expect(page.getByText(m.projectsPickerNoMatch(), { exact: true })).toBeVisible();

    await focusOn(search);
    await pressKey(search, "Escape");
    await expect(search).toHaveValue("");
    await expect(lines).toHaveCount(9);
    await expect(tab).toHaveCount(1);
    await pressKey(search, "Escape");
    await expect(tab).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
