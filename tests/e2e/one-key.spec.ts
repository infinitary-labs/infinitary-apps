import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS } from "../../src/shared/integrations";
import { SECRET_GIVE_WORDS } from "../../src/shared/secretGive";
import { SECRET_QUESTION_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import { type KeyedService, keyedService } from "../helpers/keyedServices";
import { pathWithStoppedPodman } from "../helpers/podmanStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { askTitle, pressAllow } from "./allowMenu";
import { cloudNewKey, cloudRow, fromCloudMenu, openCloudForm, typeCloudKey } from "./cloudAccounts";
import { cardBody } from "./frames";
import { leaveSettings } from "./handoverCards";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, themed } from "./pictures";
import { savedText } from "./savedText";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Intent: INF-25948, from the captain's "the key should be stored in secrets
 * so crewmates can use the same one, not having to maintain a separate key": a
 * boat.dev key typed once in Settings is one secret that the connection uses
 * with no card and a crewmate's program uses after one Allow; replacing it
 * from either place changes what both send; removing the connection keeps it
 * unless the person ticks to delete it; forgetting it ends both uses
 * (docs/secrets.md, "One key for a connection and your crewmates").
 * Data: boat.dev is a local server that takes one key and notes the key each
 * request carried; the crewmate's program is a shell script that notes the
 * digest of the key it was given; the custody is the harness's disposable one.
 * Completion signal: the keys the server received, the digests the script
 * noted, and the rows and cards shown.
 * Prerequisites: Electron and the built renderer. No account, native store or network.
 *
 * With INFINITARY_TASK_EVIDENCE_DIR set, pictures of each view land there, and
 * the release note's hero pair is taken.
 */

const NAME = "boat.dev";
const LABEL = "boat.dev API key";
const FIRST = "invented_one_key_first_value";
const RENEWED = "invented_one_key_renewed_value";
const THIRD = "invented_one_key_third_value";
const TASK = { id: "one-key-crewmate", title: "Try the release in a sandbox" };
const ASK = askTitle.secret(TASK.title, LABEL);

const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

let stand: KeyedService;
let launched: LaunchedApp;
test.beforeEach(async () => {
  stand = await keyedService("boat", FIRST);
  launched = await launchSecrets({
    env: { INFINITARY_CLOUD_SANDBOX_URL: stand.url, PATH: pathWithStoppedPodman() },
  });
});
test.afterEach(async () => {
  await launched.close();
  await stand.close();
});

test("one typed key serves the connection and a crewmate, through Replace, Remove and Forget", async () => {
  test.setTimeout(5 * 60_000);
  const { app, page, userDataDir } = launched;
  await resizeWindow(app, page, { width: 1440, height: 900 });
  const shoot = async (region: Locator, name: string) => {
    if (!evidence) return;
    for (const theme of ["dark", "light"] as const) {
      await themed(app, page, theme);
      await regionShot(region, join(evidence, `${name}-${theme}.png`));
    }
    await themed(app, page);
  };
  const integrations = settingsSection(page, "integrations");
  const secrets = settingsSection(page, "secrets");
  const view = () => page.evaluate(() => window.infinitary.secrets.view());
  const only = async () => {
    const { entries } = await view();
    expect(entries.map(({ label }) => label)).toEqual([LABEL]);
    return entries[0]?.ref ?? "";
  };
  const connect = async (key: string) => {
    const form = await openCloudForm(app, page, "boat");
    await shoot(form, "after-connect-form");
    await typeCloudKey(form, "boat", key);
    await expect(cloudRow(page, "boat")).toContainText(m.integrationsCloudRunning({ count: 0 }));
  };
  /** The connection opened: its row with what the app draws beneath it, such as its key's secret. */
  const openRow = async () => {
    await runFromSearch(app, page, "settings.integrations");
    const toggle = integrations.locator('[data-integration-toggle="boat"]');
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await pressKey(toggle, "Enter");
    return cloudRow(page, "boat").locator("..");
  };
  const openSecret = async () => {
    await runFromSearch(app, page, "settings.secrets");
    const row = secrets.locator(`[data-secret-row="${await only()}"]`);
    await expect(row).toBeVisible();
    if (!(await row.locator("details").evaluate((each: HTMLDetailsElement) => each.open)))
      await pressKey(row.locator("summary"), "Enter");
    return row;
  };
  const openCards = async () =>
    (await page.evaluate(() => window.infinitary.cards.list())).map(({ title }) => title);

  /** The connection asks boat.dev for its sandboxes: every request carries `key`, and nobody is asked. */
  const connectionSends = async (key: string, status = 200) => {
    const from = stand.asked.length;
    await runFromSearch(app, page, "settings.integrations");
    await fromCloudMenu(page, NAME, m.settingsIntegrationsCheckNow());
    await expect.poll(() => stand.asked.length).toBeGreaterThan(from);
    for (const one of stand.asked.slice(from)) expect(one).toMatchObject({ key, status });
    expect(await openCards()).toEqual([]);
  };

  const cwd = realpathSync(scratchDir("one-key-program-"));
  const noted = join(cwd, "noted");
  writeFileSync(
    join(cwd, "sandbox.sh"),
    `printf %s "$KEY" | { sha256sum 2>/dev/null || shasum -a 256; } >> '${noted}'\n`,
  );
  const programGot = () =>
    existsSync(noted)
      ? readFileSync(noted, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split(" ")[0])
      : [];
  let uses = 0;
  /** A crewmate's tool asks to run a program with the secret; answers the ask's state. */
  const crewmateAsks = (ref: string) =>
    app.evaluate(
      (_electron, { ref, task, cwd, id }) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          const receipt = await services.secrets.commandFor({ task }).inject({
            id,
            reason: "Start a sandbox and try the release there",
            cwd,
            argv: ["/bin/sh", "sandbox.sh", id],
            env: { KEY: ref },
          });
          return receipt.state;
        }),
      { ref, task: TASK.id, cwd, id: `one-key-${++uses}` },
    );
  const programUses = async (ref: string, key: string) => {
    const before = programGot();
    expect(await crewmateAsks(ref)).toBe("waiting");
    await leaveSettings(page);
    await pressAllow(shownCard(page, ASK), "once");
    await expect.poll(programGot, { timeout: 30_000 }).toEqual([...before, digest(key)]);
    await expect(shownCard(page, ASK)).toHaveCount(0);
  };

  await app.evaluate(
    (_electron, task) =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) => {
        services.tasks.create({ ...task, prompt: task.title, repoId: null });
      }),
    TASK,
  );

  let ref = "";
  await test.step("a key typed for boat.dev is one secret, which its row names, and its use asks nothing", async () => {
    await connect(FIRST);
    ref = await only();
    const row = await openRow();
    await expect(row.locator('[data-key-in-secrets="boat"]')).toContainText(LABEL);
    await shoot(row, "after-cloud-row");
    await connectionSends(FIRST);
  });

  await test.step("a crewmate's program gets nothing on Not now, and the same key after one Allow", async () => {
    expect(await crewmateAsks(ref)).toBe("waiting");
    await leaveSettings(page);
    const card = shownCard(page, ASK);
    await expect(card).toBeVisible();
    const body = cardBody(page, ASK).locator("body");
    await expect(body).toContainText(m.secretsApprovalReach({ connections: NAME }));
    await expect(body).toContainText(m.secretsApprovalReachCloud({ connections: NAME }));
    await expect(body).not.toContainText(FIRST);
    await shoot(card, "after-use-card");
    await pressKey(card.getByRole("button", { name: SECRETS_WORDS.deny, exact: true }), "Enter");
    await expect(card).toHaveCount(0);
    expect(programGot()).toEqual([]);
    await programUses(ref, FIRST);
  });

  await test.step("the connection's row opens the secret, which names the connection", async () => {
    const row = await openRow();
    await pressKey(row.locator("[data-key-open]"), "Enter");
    const secret = secrets.locator(`[data-secret-row="${ref}"]`);
    await expect(secret.locator("[data-secret-used-by]")).toHaveText(
      m.secretsUsedBy({ connections: NAME }),
    );
    await expect(secret.locator("details")).toHaveAttribute("open", "");
    await shoot(secret, "after-secret-row");
    if (evidence)
      await heroShot(app, page, {
        region: secret,
        anchors: [secrets.getByRole("heading").first()],
        name: "one-key-for-connections",
      });
  });

  await test.step("Replace in Secrets changes what both send", async () => {
    stand.takes(RENEWED);
    const row = await openSecret();
    await pressKey(row.getByRole("button", { name: SECRETS_WORDS.replace, exact: true }), "Enter");
    await secrets.getByLabel(SECRETS_WORDS.value, { exact: true }).fill(RENEWED);
    await pressKey(secrets.getByRole("button", { name: SECRETS_WORDS.save, exact: true }), "Enter");
    await expect(secrets.getByRole("status")).toContainText(NAME);
    await connectionSends(RENEWED);
    await programUses(ref, RENEWED);
  });

  await test.step("another key on the connection's row, once refused, changes what both send", async () => {
    stand.takes(THIRD);
    await connectionSends(RENEWED, 401);
    const form = cloudNewKey(page, "boat");
    await typeCloudKey(form, "boat", THIRD);
    await expect(form).toHaveCount(0);
    expect(await only()).toBe(ref);
    await connectionSends(THIRD);
    await programUses(ref, THIRD);
  });

  await test.step("a saved Never stops crewmates and leaves the connection working", async () => {
    const rule = (effect?: "never") =>
      app.evaluate(
        (_electron, { ref, effect }) =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
            const owner = await services.secrets.ready();
            const authority = owner?.protected.authority();
            const proposal =
              authority &&
              owner?.protected.proposeAuthority({
                rules: effect ? [{ id: "never-crew", effect, secret: ref }] : [],
                devices: authority.devices,
              });
            if (!owner || !proposal) return "no proposal";
            const proof = await owner.protected.confirmAuthority(
              proposal.digest,
              Date.now() + 60_000,
              "Save the decision",
            );
            return owner.protected.saveAuthority(proposal.authority, proof);
          }),
        { ref, effect },
      );
    expect(await rule("never")).toBe("stored");
    const before = programGot();
    expect(await crewmateAsks(ref).catch(() => "refused")).not.toBe("waiting");
    await connectionSends(THIRD);
    expect(programGot()).toEqual(before);
    expect(await rule()).toBe("stored");
  });

  await test.step("removing the connection keeps the secret, and the same key joins it again", async () => {
    await runFromSearch(app, page, "settings.integrations");
    await fromCloudMenu(page, NAME, INTEGRATIONS_MCP_WORDS.remove);
    const question = integrations.locator('[data-integration-remove="boat"]');
    await expect(question.getByRole("checkbox")).not.toBeChecked();
    await shoot(question, "after-remove-question");
    await pressKey(
      question.getByRole("button", { name: INTEGRATIONS_MCP_WORDS.remove, exact: true }),
      "Enter",
    );
    await expect(cloudRow(page, "boat")).toHaveCount(0);
    expect(await only()).toBe(ref);
    await programUses(ref, THIRD);
    await connect(THIRD);
    expect(await only()).toBe(ref);
  });

  await test.step("Forget names the connection, ends both uses, and its row asks for another key", async () => {
    const row = await openSecret();
    await pressKey(row.getByRole("button", { name: SECRETS_WORDS.forget, exact: true }), "Enter");
    await expect(row).toContainText(SECRET_GIVE_WORDS.forgetHolds([NAME]));
    await shoot(row, "after-forget-question");
    await pressKey(
      row.getByRole("button", { name: SECRET_QUESTION_WORDS.forget, exact: true }),
      "Enter",
    );
    await expect(secrets.getByRole("status")).toHaveText(SECRET_QUESTION_WORDS.forgotten);
    expect((await view()).entries).toEqual([]);
    expect(savedText(join(userDataDir, "secrets", "values"))).toEqual([]);
    const sent = stand.asked.length;
    const connection = await openRow();
    await expect(cloudNewKey(page, "boat")).toContainText(m.secretsKeyMissing());
    await shoot(connection, "after-key-forgotten");
    expect(await crewmateAsks(ref).catch(() => "refused")).not.toBe("waiting");
    expect(stand.asked.slice(sent)).toEqual([]);
  });

  await test.step("the connection takes another key there, and Remove with the tick deletes it too", async () => {
    await typeCloudKey(cloudNewKey(page, "boat"), "boat", THIRD);
    await expect(cloudNewKey(page, "boat")).toHaveCount(0);
    await only();
    await connectionSends(THIRD);
    await fromCloudMenu(page, NAME, INTEGRATIONS_MCP_WORDS.remove);
    const question = integrations.locator('[data-integration-remove="boat"]');
    const tick = question.getByRole("checkbox", { name: m.secretsKeyDeleteToo(), exact: true });
    await pressKey(tick, "Space");
    await expect(tick).toBeChecked();
    await pressKey(
      question.getByRole("button", { name: INTEGRATIONS_MCP_WORDS.remove, exact: true }),
      "Enter",
    );
    await expect(cloudRow(page, "boat")).toHaveCount(0);
    await expect.poll(async () => (await view()).entries).toEqual([]);
    expect(savedText(join(userDataDir, "secrets", "values"))).toEqual([]);
  });

  await test.step("no saved file, card or view holds a value", async () => {
    const shown = await page.evaluate(async () =>
      JSON.stringify([
        await window.infinitary.cards.list(),
        await window.infinitary.secrets.view(),
        await window.infinitary.integrations.list(),
      ]),
    );
    const requests = (launched.mockProvider?.requestBodies() ?? []).join("\n");
    for (const { file, text } of [
      ...savedText(userDataDir),
      { file: "the window's views", text: shown },
      { file: "what a model read", text: requests },
    ])
      for (const value of [FIRST, RENEWED, THIRD]) expect(text, file).not.toContain(value);
  });
});
