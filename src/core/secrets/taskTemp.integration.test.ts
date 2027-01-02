import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { secretBringRows } from "@shared/secretBring";
import { SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { INPUT } from "../../../tests/helpers/settingsHome";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import { PlacedTasks } from "../helper/placedTasks";
import { SessionHostSecrets } from "../helper/sessionHostSecrets";
import { TaskService } from "../tasks/taskService";
import type { SecretBringCommand } from "./bring";
import type { SecretsSettings } from "./settings";
import { startSecrets } from "./wiring";

// Intent: issue #4068: two tasks' programs never meet in one temporary folder, and a program a
// task runs through Secrets finds what the task's shell wrote to $TMPDIR (docs/task-retention.md,
// "What its programs take as their temporary folder"). The home's Secrets and the work computer's
// are the app's own wiring, and the programs real /bin/sh runs; custody and the confirmation are
// stand-ins, and every value is invented.
const BUILD_MAC = { id: "work-mac-1", label: "Build Mac" };
const TASKS = ["one", "two"];
type Raised = Omit<Card, "author" | "priority" | "status" | "createdAt">;
type Command = Pick<ReturnType<SecretsSettings["commandFor"]>, "inject"> &
  Partial<Pick<SecretBringCommand, "bring">>;

async function home() {
  const userData = scratchDir("secrets-task-temp-");
  const cards: Raised[] = [];
  let ended = 0;
  let decide: ((offer: string) => Promise<void>) | undefined;
  const { secrets, secretBrings } = startSecrets({
    host: {
      custody: disposableCustody(),
      authentication: { available: async () => true, confirm: async () => true },
    },
    appDownload: "",
    userData,
    worktreesDir: join(userData, "worktrees"),
    beforeUse: async () => {},
    supervisor: {
      cards: {
        get: () => undefined,
        values: () => [].values(),
        hostCards: { raiseHostCard: (card) => void cards.push(card), withdrawHostCard: () => {} },
      },
      steer: {
        secretsUseStarted: () => {},
        secretsUseEnded: () => void ended++,
        secretsAnswered: () => {},
      },
      hostOps: {
        setSecretsDecision: (decision) => {
          decide = decision;
        },
      },
    },
    tasks: {
      onChange: () => () => {},
      listedTasks: new TaskService({
        db: freshDatabase(),
        repos: { get: () => undefined },
        strict: true,
      }).listedTasks,
      get: () => ({ status: "active", title: "Deploy the site" }),
      closedSince: () => false,
      projects: { get: () => undefined },
    } as unknown as Parameters<typeof startSecrets>[0]["tasks"],
    emit: () => {},
  });
  await secrets.put(INPUT);
  /** Allows the newest card's use once, and waits for its program to end. */
  const allow = async () => {
    const before = ended;
    const effect = cards
      .at(-1)
      ?.actions.find((action) => action.label === SECRETS_WORDS.once)?.effect;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("No Only this time on the card.");
    await decide?.(effect.arg);
    await vi.waitFor(() => expect(ended).toBe(before + 1), { timeout: 20_000 });
  };
  const bring = async () => {
    const card = cards.at(-1);
    const offer = card && secretBringRows({ ...card, author: "host" });
    if (!offer) throw new Error("The card offers no rows.");
    expect((await secretBrings.bringInto({ pass: offer.pass, picked: ["s1"] })).brought).toBe(true);
  };
  const temp = (task: string) => {
    const folder = join(userData, "crewmates", task, "temp");
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  const command = (task: string): Command => ({
    ...secrets.commandFor({ task }),
    ...secretBrings.commandFor(task),
  });
  return { secrets, secretBrings, allow, bring, temp, command };
}

/** The same tasks on a computer that runs work, as its session host gives each its Secrets. */
function workComputer(at: Awaited<ReturnType<typeof home>>) {
  const tasks = new PlacedTasks(scratchDir("secrets-task-temp-work-"));
  const runs = scratchDir("secrets-task-temp-runs-");
  const secrets = new SessionHostSecrets(
    { tasks, homeChanges: () => CONTRACT_CHANGES.names } as unknown as ConstructorParameters<
      typeof SessionHostSecrets
    >[0],
    {
      home: {
        asks: () => ({}),
        call: async ({ task }: { task: string }, channel: string, asked: never) => {
          const { callId, input, request } = asked as {
            callId: string;
            input: never;
            request: string;
          };
          const context = { task, computer: BUILD_MAC };
          if (channel === "inf:work:secret-bring")
            return at.secretBrings.elsewhere(task, BUILD_MAC, input, callId);
          if (channel === "inf:work:secret-take") return at.secrets.take(context, request, callId);
          return at.secrets.elsewhere(context, input);
        },
      },
      log: () => {},
    } as unknown as ConstructorParameters<typeof SessionHostSecrets>[1],
  );
  return {
    temp: (task: string) => tasks.ensure(task).temp,
    command: (task: string): Command =>
      secrets.usesOf({ task } as Parameters<typeof secrets.usesOf>[0], runs, {
        secretBrings: true,
      } as Parameters<typeof secrets.usesOf>[2]),
  };
}

/** A program that keeps what it finds in $TMPDIR/note beside itself, and prints one value to bring. */
function program() {
  const cwd = realpathSync(scratchDir("secrets-task-temp-project-"));
  const path = join(cwd, "deploy");
  writeFileSync(
    path,
    `#!/bin/sh\ncat "$TMPDIR/note" > '${cwd}/found'\nprintf 'NEW_KEY=invented-value\\0'\n`,
  );
  chmodSync(path, 0o755);
  return { cwd, path, found: () => readFileSync(join(cwd, "found"), "utf8") };
}

const PLACES = ["at the home", "on a computer that runs work"] as const;

describe.skipIf(process.platform === "win32").each(PLACES)(
  "a task's Secrets program %s",
  (place) => {
    const open = async () => {
      const at = await home();
      const { temp, command } = place === PLACES[0] ? at : workComputer(at);
      // What each task's own shell wrote there.
      for (const task of TASKS) writeFileSync(join(temp(task), "note"), `${task}'s words`);
      return { at, command };
    };

    it("reads its own task's temporary folder when it runs with a secret", {
      timeout: 60_000,
    }, async () => {
      const { at, command } = await open();
      for (const task of TASKS) {
        const run = program();
        const asked = await command(task).inject({
          id: "deploy",
          reason: "Deploy the site",
          argv: [run.path],
          cwd: run.cwd,
          env: { DEPLOY_TOKEN: INPUT.ref },
        });
        expect(asked.state).toBe("waiting");
        await at.allow();
        expect(run.found()).toBe(`${task}'s words`);
      }
    });

    it.each([
      ["", {}],
      [" with a kept key", { uses: { VAULT_SESSION: INPUT.ref } }],
    ])("reads it when a secret is brought from it%s", { timeout: 60_000 }, async (_how, more) => {
      const { at, command } = await open();
      for (const task of TASKS) {
        const run = program();
        const asked = await command(task).bring?.({
          id: "vault",
          reason: "Bring the new key",
          from: {
            tool: "Automic Vault",
            source: { run: [run.path], folder: run.cwd },
            reads: "env0",
            secrets: [{ name: "NEW_KEY", as: `New key ${task}` }],
            ...more,
          },
        });
        expect(asked).toEqual({ bring: "vault", state: "waiting" });
        await at.bring();
        expect(run.found()).toBe(`${task}'s words`);
      }
    });
  },
);
