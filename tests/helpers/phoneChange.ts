import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimLink } from "@core/devices/dial";
import type { Core } from "@core/index";
import { openDatabase } from "@core/storage/db";
import { seedTask } from "@core/tasks/seedTask";
import { seedProject } from "@core/workspace/seedProject";
import { CHANGE_LINES_PAGE } from "@shared/changeLines";
import { DEVICE_SETUP_ACTIONS, deviceSetupCardId } from "@shared/deviceSetup";
import {
  CHANGE_BRANCH,
  CODE,
  LONG,
  MARKED_LINE,
  makeChange,
  PAGE_LIKE,
  RENAMED,
  WIDE,
} from "./changeToRead";
import { seedDelivery } from "./taskDelivery";

/** The titles of the cards whose changes the phone opens. */
export const PHONE_CHANGE_TITLE = "The price total is ready to merge";
export const PHONE_CHANGE_AWAY_TITLE = "The delivery price is ready to merge";
/** The computer that holds the second card's change, and is never there to answer. */
export const PHONE_CHANGE_COMPUTER = "Studio Mac";

/** The card whose choice still waits with Undo as the change opens. */
export const PHONE_CHANGE_FIRST_TITLE = "Pick a name for the basket page";

const TASK = "phone-change";
const AWAY = "phone-change-away";
const FIRST = "phone-change-first";
const PROJECT = "repo-phone-shop";
/** A version no folder of the test home holds. */
let AWAY_HEAD = "5".repeat(40);
let AWAY_BASE = "4".repeat(40);
let studio = "";

/**
 * The computer's side of reading a change's lines (docs/ios.md, "A change's lines", and docs/android/changes-lines.md): a project with
 * no page online, a change of over a thousand files with a file of a very long line, and its merge card. The card asks
 * for a pick and some words too, which reading the change must leave as they are.
 */
export function phoneChange(
  core: Core,
  userData: string,
  cardRequests: { channel: string; args: unknown }[],
) {
  const { tasks, repos, supervisor } = core.services;
  const { cards } = supervisor;
  const worktreeDir = join(userData, "crew", TASK);
  let change: ReturnType<typeof makeChange> | undefined;
  let firstCard = "";

  /** The branch's newest version and its count, as the computer's own reading records them. */
  const offer = ({ dir, git }: ReturnType<typeof makeChange>) => {
    const head = git("-C", dir, "rev-parse", CHANGE_BRANCH);
    const base = git("-C", dir, "merge-base", "main", CHANGE_BRANCH);
    const counts = git("-C", dir, "diff", "--numstat", base, head)
      .split("\n")
      .map((line) => line.split("\t").map((count) => Number(count) || 0));
    const sum = (at: number) => counts.reduce((all, line) => all + (line[at] ?? 0), 0);
    const changeLines = { base, head, added: sum(0), deleted: sum(1), at: Date.now() };
    seedDelivery(tasks, TASK, {
      mode: "local-only",
      ci: "green",
      ciAt: Date.now(),
      headSha: head,
      changeLines,
    });
    return changeLines;
  };
  /** Each file's place in the change's list: the written ones in path order, then the generated one. */
  const places = ({ dir, git }: ReturnType<typeof makeChange>) => {
    const paths = git("-C", dir, "diff", "--name-only", "-M", "main", CHANGE_BRANCH).split("\n");
    const written = paths.filter((path) => !path.endsWith(".gen.ts"));
    const at = (path: string) => written.indexOf(path);
    return {
      count: `${paths.length.toLocaleString("en")} files`,
      files: {
        picture: at("art/logo.png"),
        code: at(CODE),
        long: at(LONG),
        wide: at(WIDE),
        renamed: at(RENAMED.to),
      },
    };
  };
  const risk = { level: "low" as const, why: "One small part of the shop" };
  const show = (taskId: string, id: string, title: string, body: string) => {
    const cardId = cards.emitCrewmateCard(
      taskId,
      {
        id,
        title,
        body,
        risk: {
          declared: {
            blast: risk,
            behavior: risk,
            undo: risk,
            evidence: risk,
            sensitivity: risk,
            novelty: risk,
            deps: risk,
          },
        },
        actions: [
          { id: "later", label: "Not yet", follows: "The change waits on its branch." },
          {
            id: "merge",
            label: "Merge",
            default: true,
            effect: { kind: "merge" as const, after: "close" as const },
          },
        ],
      },
      title,
      "Sonnet 5.5",
      "on Mac mini",
    );
    cards.closeOut({ kind: "crewmate", taskId }, "idle");
    cards.flushBroadcast();
    return cardId;
  };
  const showChange = (words: string) =>
    show(
      TASK,
      "price-total",
      PHONE_CHANGE_TITLE,
      `<h3>Why</h3><p>${words}</p>
      <p><label><input type="checkbox" name="round"> Round to whole euros</label></p>
      <p><label>Say it in the note <input type="text" name="note"></label></p>`,
    );

  return {
    async command(command: string): Promise<unknown> {
      switch (command) {
        case "POST change-card": {
          change = makeChange(userData, worktreeDir);
          const db = openDatabase(userData);
          try {
            seedProject(db, {
              id: PROJECT,
              path: change.dir,
              name: "shop",
              setupKind: "init",
              origin: null,
              runsOn: null,
              delivery: "local-only",
              rigor: "quick",
            });
          } finally {
            db.close();
          }
          seedTask(tasks, {
            id: TASK,
            title: "Add up the basket",
            status: "idle",
            repoId: PROJECT,
            repoDir: change.dir,
            branch: CHANGE_BRANCH,
            worktreeDir,
          });
          const { added, deleted } = offer(change);
          const cardId = showChange("The total ignored the prices.");
          return {
            cardId,
            title: PHONE_CHANGE_TITLE,
            added,
            deleted,
            marked: MARKED_LINE,
            pageLike: PAGE_LIKE,
            nextPage: `const line${CHANGE_LINES_PAGE + 1} = `,
            ...places(change),
          };
        }
        // The crewmate goes on while the change is read: one more line in the code file, and the card offers it.
        case "POST change-newer": {
          if (!change) throw new Error("There is no change yet");
          writeFileSync(
            join(worktreeDir, CODE),
            "// Adds up a basket.\nexport const total = newest;\n",
          );
          change.git("-C", worktreeDir, "commit", "--quiet", "--all", "-m", "fix: one more line");
          const { added, deleted } = offer(change);
          const cardId = showChange("The total ignored the taxes.");
          return { cardId, added, deleted };
        }
        case "POST change-first": {
          seedTask(tasks, { id: FIRST, title: PHONE_CHANGE_FIRST_TITLE, status: "idle" });
          firstCard = cards.emitCrewmateCard(
            FIRST,
            {
              id: "basket-name",
              title: PHONE_CHANGE_FIRST_TITLE,
              body: "<p>The page can be called Basket or Your order.</p>",
              actions: [
                { id: "wait", label: "Later" },
                { id: "go", label: "Call it Basket", default: true },
              ],
            },
            PHONE_CHANGE_FIRST_TITLE,
            "Sonnet 5.5",
            "on Mac mini",
          );
          cards.closeOut({ kind: "crewmate", taskId: FIRST }, "idle");
          cards.flushBroadcast();
          return { cardId: firstCard, title: PHONE_CHANGE_FIRST_TITLE };
        }
        // How often the first card's choice arrived, and whether the card is still open.
        case "GET change-sent":
          return {
            times: cardRequests.filter(
              ({ channel, args }) =>
                channel === "inf:cards:act" && Array.isArray(args) && args[0] === firstCard,
            ).length,
            open: cards.snapshot().some((card) => card.id === firstCard),
          };
        // A change made on another computer, which is off: the home holds its count and none of its files.
        case "POST change-arrives": {
          const shop = repos.get(PROJECT)?.path ?? "";
          change!.git("-C", shop, "fetch", "--quiet", studio, "HEAD:refs/heads/inf/price-delivery");
          return {};
        }
        case "POST change-away": {
          {
            const shop = repos.get(PROJECT)?.path ?? "";
            const { git } = change!;
            studio = `${shop}-studio`;
            git("clone", "--quiet", "--no-hardlinks", "--branch", "main", shop, studio);
            AWAY_BASE = git("-C", studio, "rev-parse", "HEAD").trim();
            writeFileSync(join(studio, "delivery.ts"), "export const delivery = 4;\n");
            git("-C", studio, "add", "--all");
            git("-C", studio, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--quiet", "-m", "fix: price the delivery");
            AWAY_HEAD = git("-C", studio, "rev-parse", "HEAD").trim();
          }
          const invitation = await core.dispatch("inf:devices:invite", [{ kind: "mac" }]);
          const grant = await claimLink(invitation.link, {
            kind: "mac",
            name: PHONE_CHANGE_COMPUTER,
            user: { name: "studio", uid: 503 },
          });
          const computer = grant.deviceId;
          await core.dispatch("inf:cards:act", [
            deviceSetupCardId(computer),
            DEVICE_SETUP_ACTIONS.notNow,
            "chrome",
          ]);
          seedTask(tasks, {
            id: AWAY,
            title: "Price the delivery",
            status: "idle",
            repoId: PROJECT,
            repoDir: repos.get(PROJECT)?.path ?? "",
            branch: "inf/price-delivery",
            deviceId: computer,
          });
          seedDelivery(tasks, AWAY, {
            mode: "local-only",
            ci: "green",
            ciAt: Date.now(),
            headSha: AWAY_HEAD,
            changeLines: {
              base: AWAY_BASE,
              head: AWAY_HEAD,
              added: 12,
              deleted: 3,
              at: Date.now(),
            },
          });
          const cardId = show(
            AWAY,
            "price-delivery",
            PHONE_CHANGE_AWAY_TITLE,
            "<h3>Why</h3><p>Delivery was free by mistake.</p>",
          );
          return { cardId, title: PHONE_CHANGE_AWAY_TITLE, computer: PHONE_CHANGE_COMPUTER };
        }
        default:
          return undefined;
      }
    },
  };
}
