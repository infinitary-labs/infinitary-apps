import { join } from "node:path";
import { keptPagesIn } from "@core/browser/keptPages";
import type { HostCapabilities } from "@core/host";
import type { Core } from "@core/index";
import { appPathsFor } from "@core/paths";
import { seedTask } from "@core/tasks/seedTask";

/** A host that can keep task browsers, so a task's stopped one is read; it never opens a page. */
export const unopenedBrowser: HostCapabilities["browser"] = {
  open: async () => {
    throw new Error("The phone test home never opens a task browser");
  },
};

/** The stopped browser a card's strip names, as a restart leaves it kept in its task's folder. */
function keepStoppedTideBrowser(core: Core, userData: string) {
  const id = "phone-tide-page";
  if (core.services.tasks.get(id)) return;
  keptPagesIn((task) => join(appPathsFor(userData).crewmatesDir, task)).write(id, {
    fact: {
      state: "stopped",
      stopped: "gone",
      quit: true,
      at: Date.now(),
      url: "https://tides.example.com/",
      site: "tides.example.com",
      session: "phone-tide-session",
      generation: 1,
    },
  });
  // Seeded after the record: the home reads a changed task's browser at once, and only once.
  seedTask(core.services.tasks, { id, title: "Watch the tide page", status: "idle" });
}

/**
 * The computer-only controls: a stopped browser's strip, drawn on the face only, over a Settings choice
 * drawn on both sides.
 */
export function raiseComputerChoicesCard(core: Core, userData: string, body: string) {
  const { number } = JSON.parse(body) as { number?: unknown };
  if (typeof number !== "number") throw new Error("A computer-only card needs its number");
  const title = `Watch the tide page ${number}`;
  keepStoppedTideBrowser(core, userData);
  // The second card's body is long, so its choices follow the body and its press answers beside them there.
  const tides = "<p>The evening tide turns at the outer marker.</p>".repeat(number === 2 ? 30 : 0);
  if (number === 3 || number === 4) return raiseNoReplyCard(core, title, number === 3);
  const id = core.services.supervisor.addFirstmateCard({
    id: `phone-computer-choices-${number}`,
    title,
    holdsPlace: true,
    body: `<p>The tide page opens on your computer.</p>${tides}`,
    attachment: {
      kind: "browser",
      label: "Open browser",
      taskId: "phone-tide-page",
      session: "phone-tide-session",
      generation: 1,
    },
    actions: [
      { id: "keep", label: "Keep waiting", default: true },
      { id: "settings", label: "Open Settings", effect: { kind: "open", target: "settings" } },
    ],
  });
  // A card turns to its thread only once the thread holds a line.
  core.services.supervisor.cards.addMessage(id, "firstmate", "The tide page is ready.");
  return { title };
}

/**
 * A first mate card that takes no reply, as the welcome turns it off, under a long body that names a saved note.
 * With its one choice the foot is that choice alone, which stays pinned on an upright iPhone with too little of the
 * pinned share left for a press's answer; with none the card has no foot at all.
 */
function raiseNoReplyCard(core: Core, title: string, choice: boolean) {
  const tides = "<p>The evening tide turns at the outer marker.</p>".repeat(choice ? 30 : 0);
  core.services.supervisor.cards.put({
    id: choice ? "phone-pinned-choice" : "phone-footless-note",
    author: "firstmate",
    priority: 90,
    meta: "Harbour",
    status: "ready",
    createdAt: Date.now(),
    replies: false,
    title,
    body: `<p><a data-inf-entry="f-7tide2">Open the tide note</a></p>${tides}`,
    actions: choice
      ? [{ id: "keep", label: "Keep waiting", variant: "primary", default: true, declines: true }]
      : [],
  });
  return { title };
}

/** A thread line on a card already up, so a journey can turn it over. */
export function addCardLine(core: Core, body: string) {
  const { title } = JSON.parse(body) as { title?: unknown };
  const { cards } = core.services.supervisor;
  const card = cards.snapshot().find((one) => one.title === title);
  if (!card) throw new Error(`No card is titled ${String(title)}`);
  cards.addMessage(card.id, "firstmate", "This one waits for you.");
  return { ok: true };
}
