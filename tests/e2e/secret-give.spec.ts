import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Page, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { hostEnv } from "../../src/core/hostEnv";
import { SECRET_GIVE_COMMAND_WORDS } from "../../src/core/secrets/commandWords";
import { SECRETS_COMMAND } from "../../src/core/secrets/requests";
import { SECRET_GIVE_WORDS } from "../../src/shared/secretGive";
import { SECRET_QUESTION_WORDS, SECRETS_WORDS } from "../../src/shared/secrets";
import {
  addedNote,
  NOTES_ADD_TOOL,
  NOTES_KEY_VARIABLE,
  publishNotes,
  SAMPLE_NOTES,
} from "../helpers/mcpStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { readSavedData } from "./savedData";
import { savedText } from "./savedText";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

// Intent: INF-17632, from the captain's words "the app should NEVER rely on
// the user to do manual steps like this ... the user should only need to grant
// permissions, never doing manual mechanical steps themselves": a crewmate asks
// by command, one Allow by keys hands a kept secret to a connection's program,
// and a failure changes nothing.
// Data: the notes stand-in (`tests/helpers/mcpStandIn.ts`), a real MCP program
// started by the app, which stops when its book names a key and the variable
// holds another; the real app, renderer, IPC, task command, connections and
// sealed files over the disposable custody and confirmation of
// `launchSecrets`. Completion: the program answers with the key, the card goes
// and the command's status reads how it ended. Prerequisites: Electron, the
// built renderer and Node; no account, native store or network. Shared
// resources: none beyond its own scratch folders.
const TASK = { id: "secret-give-proof-task", title: "Connect the notes" };
const SECRET = { label: "Notes key", value: "invented_give_17632_first_value" };
const RENEWED = "invented_give_17632_renewed_value";
const NAME = "Notes";
const REASON = "The notes service needs its key";
const TITLE = SECRET_GIVE_WORDS.title(SECRET.label, NAME);

let launched: Awaited<ReturnType<typeof launchSecrets>> | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function home({ connected }: { connected: boolean }) {
  launched = await launchSecrets();
  const { app, page, userDataDir } = launched;
  const book = join(scratchDir("secret-give-notes-"), "notes.json");
  const serveNotes = (key?: string) =>
    publishNotes(book, { notes: [...SAMPLE_NOTES], ...(key ? { key } : {}) });
  serveNotes();
  const standIn = join(process.cwd(), "tests", "helpers", "mcpStandIn.ts");
  const program = `'${process.execPath}' '${standIn}' stdio modern '${book}'`;
  const { shell, ref } = await app.evaluate(
    async (_electron, { task, secret, add }) => {
      const { services } = (globalThis as SecretsJourneyGlobal).secretsJourney.core;
      if (!services.taskCommands) throw new Error("No task channel in the isolated app.");
      const { entries } = await services.secrets.put({
        label: secret.label,
        environment: "",
        value: secret.value,
        expectedVersion: 0,
        expectedRevision: null,
      });
      const ref = entries[0]?.ref;
      if (!ref) throw new Error("The secret was not kept.");
      if (add) {
        const { id } = await services.integrations.add("mcp", { name: add.name, runs: add.runs });
        const row = services.integrations.view().integrations.find((one) => one.id === id);
        services.integrations.setRule(id, add.allowed, true, row?.runsRevision);
      }
      services.tasks.create({ ...task, prompt: task.title, repoId: null });
      const shell = services.taskCommands.grant("secret-give-proof", {
        secrets: services.secrets.commandFor({ task: task.id }),
      });
      return { shell, ref };
    },
    {
      task: TASK,
      secret: SECRET,
      add: connected ? { name: NAME, runs: program, allowed: NOTES_ADD_TOOL } : null,
    },
  );
  const [bin] = shell.path;
  if (!bin) throw new Error("The task channel supplied no command folder.");
  const said: string[] = [];
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(join(bin, SECRETS_COMMAND), args, {
      env: { ...hostEnv(), ...shell.env, PATH: [...shell.path, hostEnv().PATH].join(":") },
      encoding: "utf8",
    });
    said.push(stdout);
    return decode(stdout);
  };
  const give = async (id: string, runs?: string) => {
    const to = { connection: NAME, variable: NOTES_KEY_VARIABLE, ...(runs ? { runs } : {}) };
    expect(
      await run("give", ref, "--to", JSON.stringify(to), "--reason", REASON, "--id", id),
    ).toEqual({ give: { give: id, state: "waiting" }, help: SECRET_GIVE_COMMAND_WORDS.waiting });
    await expect(shownCard(page, TITLE)).toBeVisible();
  };
  return {
    app,
    page,
    userDataDir,
    program,
    serveNotes,
    run,
    give,
    ended: (id: string, state: string) =>
      expect
        .poll(async () => ((await run("status", id)) as { give?: { state: string } }).give?.state)
        .toBe(state),
    /** The connection's own row, as the integrations page reads it. */
    row: async () =>
      (await page.evaluate(() => window.infinitary.integrations.list())).integrations.find(
        (one) => one.name === NAME,
      ),
    /** What the program answers a crewmate's call of the action set to Always allow. */
    addNote: () =>
      app.evaluate(
        async (_electron, { taskId, name, action }) => {
          const { services } = (globalThis as SecretsJourneyGlobal).secretsJourney.core;
          const answer = await services.integrations.call(
            { kind: "task", taskId },
            name,
            action,
            { text: "Book the van" },
            "Add the note.",
          );
          return answer.text;
        },
        { taskId: TASK.id, name: NAME, action: NOTES_ADD_TOOL },
      ),
    /** How many sealed values Secrets holds, a connection's hidden copy among them. */
    copies: () => savedText(join(userDataDir, "secrets", "values")).length,
    heard: (id: string) =>
      readSavedData(
        userDataDir,
        (db) =>
          db
            .prepare("SELECT payload FROM inbox WHERE recipient = ? AND payload LIKE ?")
            .all(TASK.id, `%secrets-give-ended%"give":"${id}"%`).length,
      ),
    /** No command answer and no saved file holds a value, sealed ones aside. */
    leaksNothing: () => {
      const kept = [
        ...savedText(userDataDir),
        { file: "the command's answers", text: said.join("\n") },
      ];
      for (const { file, text } of kept)
        for (const value of [SECRET.value, RENEWED]) {
          expect(text, file).not.toContain(value);
          expect(text, file).not.toContain(Buffer.from(value).toString("base64"));
        }
    },
  };
}

const press = (page: Page, label: string) =>
  pressKey(shownCard(page, TITLE).getByRole("button", { name: label, exact: true }), "Enter");

test("one Allow by keys gives a connection its key and keeps what was allowed there", async () => {
  const h = await home({ connected: true });
  // The service begins to need its key: only a start with it answers from now on.
  h.serveNotes(SECRET.value);
  await h.give("notes");
  const body = cardBody(h.page, TITLE).locator("body");
  for (const fact of [
    SECRET.label,
    NAME,
    NOTES_KEY_VARIABLE,
    REASON,
    SECRET_GIVE_WORDS.usedValue,
    ...SECRET_GIVE_WORDS.staysLines({ actions: [NOTES_ADD_TOOL], groups: [], events: [] }),
  ])
    await expect(body).toContainText(fact);
  await expect(body).toContainText("mcpStandIn.ts");
  await expect(body).not.toContainText(SECRET.value);

  await press(h.page, SECRET_GIVE_WORDS.allow);
  await expect(shownCard(h.page, TITLE)).toHaveCount(0);
  await h.ended("notes", "given");
  await expect.poll(() => h.heard("notes")).toBe(1);
  // Its action still runs with no question.
  expect(await h.addNote()).toContain(addedNote(SAMPLE_NOTES.length + 1));
  expect((await h.row())?.health).toBe("ok");
  h.leaksNothing();
});

test("an Allow whose program does not answer with the key changes nothing", async () => {
  const h = await home({ connected: true });
  h.serveNotes("another-services-key");
  const before = await h.row();
  expect(h.copies()).toBe(1);
  await h.give("notes");
  await press(h.page, SECRET_GIVE_WORDS.allow);
  await h.ended("notes", "failed");
  await expect.poll(() => h.heard("notes")).toBe(1);
  const after = await h.row();
  expect(after?.runsRevision).toBe(before?.runsRevision);
  expect(after?.actions).toEqual(before?.actions);
  await expect.poll(h.copies).toBe(1);
  // The program from before still answers, under the same Always allow.
  expect(await h.addNote()).toContain(addedNote(SAMPLE_NOTES.length + 1));
  h.leaksNothing();
});

test("a connection that cannot start without its key is added by the same Allow", async () => {
  const h = await home({ connected: false });
  h.serveNotes(SECRET.value);
  await h.give("refused", h.program);
  await expect(cardBody(h.page, TITLE).locator("body")).toContainText(SECRET_GIVE_WORDS.added);
  await press(h.page, SECRETS_WORDS.deny);
  await expect(shownCard(h.page, TITLE)).toHaveCount(0);
  await h.ended("refused", "not-given");
  expect(await h.row()).toBeUndefined();

  await h.give("notes", h.program);
  await press(h.page, SECRET_GIVE_WORDS.allow);
  await h.ended("notes", "given");
  const row = await h.row();
  expect(row?.health).toBe("ok");
  expect(row?.actions.map((action) => action.name)).toContain(NOTES_ADD_TOOL);
  h.leaksNothing();
});

test("Replace updates the connection and names it, and Forget names where a copy stays", async () => {
  const h = await home({ connected: true });
  h.serveNotes(SECRET.value);
  await h.give("notes");
  await press(h.page, SECRET_GIVE_WORDS.allow);
  await h.ended("notes", "given");

  // Only a start with the renewed value answers from here on.
  h.serveNotes(RENEWED);
  await runFromSearch(h.app, h.page, "settings.secrets");
  const section = settingsSection(h.page, "secrets");
  const row = section.getByRole("listitem").filter({ hasText: SECRET.label });
  await pressKey(row.locator("summary"), "Enter");
  await pressKey(row.getByRole("button", { name: SECRETS_WORDS.replace, exact: true }), "Enter");
  await section.getByLabel(SECRETS_WORDS.value, { exact: true }).fill(RENEWED);
  await pressKey(section.getByRole("button", { name: SECRETS_WORDS.save, exact: true }), "Enter");
  await expect(section.getByRole("status")).toHaveText(
    SECRET_GIVE_WORDS.saved([NAME], [], SECRETS_WORDS.saved),
  );
  await expect.poll(h.addNote).toContain(addedNote(SAMPLE_NOTES.length + 1));

  await expect(row.locator("summary")).toBeVisible();
  const forget = row.getByRole("button", { name: SECRETS_WORDS.forget, exact: true });
  if (!(await forget.isVisible())) await pressKey(row.locator("summary"), "Enter");
  await pressKey(forget, "Enter");
  await expect(row).toContainText(SECRET_GIVE_WORDS.forgetHolds([NAME]));
  await pressKey(
    row.getByRole("button", { name: SECRET_QUESTION_WORDS.forget, exact: true }),
    "Enter",
  );
  await expect(section.getByRole("status")).toHaveText(SECRET_QUESTION_WORDS.forgotten);
  // The connection keeps its own copy, as the question said.
  expect((await h.row())?.health).toBe("ok");
  h.leaksNothing();
});
