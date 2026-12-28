import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, inFrameTitled, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A merge card's facts share the buttons' row when every fact fits there, and
 * otherwise keep the card's full width above the buttons (INF-17677; the
 * captain: "sometime we have a lot more facts - how does this work"). What
 * decides is the drawn width, so the same card moves its facts as it narrows,
 * and as the host writes a longer reference into the strip. That the merge
 * closes the task waits on the merge button's rest.
 *
 * At fractional window sizes such as 125%, measuring the facts strip
 * independently of its current width with room for pixel snapping keeps the
 * reply bar steady across frames instead of wrapping and unwrapping between
 * frames.
 */

const TITLE = "The meter test reads after the write";
/** A pushed branch's name, its line counts and those of its generated files, as this project's own merge cards carry. */
const LONG_REFERENCE =
  '<span data-fact="lines"><span class="inf-foot-v">inf/keep-search-filters-a4c1 +1,530 -214 +6,023 -290 generated</span></span>';
const COUNT_UPDATES = [
  { project: "harbor-notes", lines: "+6,538 −2,994" },
  { project: "harbor-deployments", lines: "+6,538 −2,994" },
  { project: "harbor-deployments-eu-west1", lines: "+6,538 −2,994" },
] as const;

const box = (selector: string) => inShown(selector).getBoundingClientRect();

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function sampleSteady(frames = 18): Promise<{ replyDelta: number; flexValues: string[] }> {
  const layer = document.querySelector<HTMLElement>("[data-card-layer]");
  if (!layer) throw new Error("The page drew no [data-card-layer]");
  const tops: number[] = [];
  const flexValues: string[] = [];
  for (let i = 0; i < frames; i++) {
    await nextFrame();
    const top = box("[data-card-comment-row]").top - layer.getBoundingClientRect().top;
    tops.push(Math.round(top * 100) / 100);
    flexValues.push(inShown("[data-card-facts]").style.flex);
  }
  return {
    replyDelta: Math.round((Math.max(...tops) - Math.min(...tops)) * 100) / 100,
    flexValues: [...new Set(flexValues)],
  };
}

/** Where the facts stand against the buttons, once two frames in a row read the same. */
async function place(): Promise<"beside" | "above" | "crossing"> {
  await stageAtRest();
  const facts = box("[data-card-facts]");
  const button = box("[data-card-action-default]");
  const row = inShown("[data-card-actions]");
  const rowBox = row.getBoundingClientRect();
  const zoom = row.offsetWidth > 0 ? rowBox.width / row.offsetWidth : 1;
  const style = getComputedStyle(row);
  const room =
    rowBox.width -
    (Number.parseFloat(style.paddingInlineStart) + Number.parseFloat(style.paddingInlineEnd)) *
      zoom;
  if (facts.bottom <= button.top && Math.abs(facts.width - room) < zoom) return "above";
  if (facts.right <= button.left && facts.top < button.bottom && facts.bottom > button.top)
    return "beside";
  return "crossing";
}

/** Every fact the strip draws, whole, and on how many lines: read inside its frame, so it closes over nothing. */
function drawnFacts(): { cut: string[]; lines: number } {
  const facts = [...document.querySelectorAll<HTMLElement>("[data-fact]")];
  const middles = facts.map((fact) => {
    const { top, height } = fact.getBoundingClientRect();
    return Math.round((top + height / 2) / 8);
  });
  return {
    cut: facts.filter((fact) => fact.scrollWidth > fact.clientWidth + 1).map((f) => f.innerText),
    lines: new Set(middles).size,
  };
}
const facts = () => inFrameTitled(`${TITLE} facts`, drawnFacts);

test("a merge card's facts start the buttons' row while every fact fits, and take rows of their own otherwise", async () => {
  const home = subscribed(await seededHome({ title: TITLE, merge: "Merge" }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);

  // Section: few facts share one row with the buttons, each drawn whole on one line.
  await expect.poll(place).toBe("beside");
  expect(await facts()).toEqual({ cut: [], lines: 1 });

  // Section: the merge says that it closes the task on rest, and nowhere in the open.
  expect(inShown("[data-card-actions]").textContent).not.toContain(m.mergeLineCloses());
  const merge = inShown("[data-card-action-default]");
  expect(merge.getAttribute("aria-description")).toBe(m.mergeLineCloses());
  await userEvent.hover(merge);
  await expect.element(page.getByText(m.mergeLineCloses(), { exact: true })).toBeVisible();
  await userEvent.unhover(merge);

  // Section: a longer reference, written into the strip while the card is up, moves the facts above; its end brings them back.
  const cards = home["inf:cards:list"] as Card[];
  const rewritten = (change: (body: string) => string) =>
    cards.map((card) => (card.title === TITLE ? { ...card, body: change(card.body) } : card));
  const longer = (body: string) => {
    const end = "</span></p>";
    const at = body.lastIndexOf(end);
    if (at < 0) throw new Error("The card's strip has no reference");
    return `${body.slice(0, at)}${LONG_REFERENCE}${body.slice(at)}`;
  };
  bridge.push("inf:cards", rewritten(longer));
  await expect.poll(place).toBe("above");
  expect((await facts()).cut).toEqual([]);
  bridge.push("inf:cards", cards);
  await expect.poll(place).toBe("beside");

  // Section: something that needs the captain takes lines of its own, so the facts stand above however short they are.
  const needs = '<section class="inf-foot-needs"><p class="inf-foot-why">Paused.</p></section>';
  bridge.push(
    "inf:cards",
    rewritten((body) =>
      body.replace(/<\/p>(<\/div>|<p class="inf-merge-closes")/, `</p>${needs}$1`),
    ),
  );
  await expect
    .poll(() => inFrameTitled(`${TITLE} facts`, () => document.body.innerText))
    .toContain("Paused.");
  await expect.poll(place).toBe("above");
  bridge.push("inf:cards", cards);
  await expect.poll(place).toBe("beside");

  const withCounts = (project: string, lines: string) =>
    rewritten((body) =>
      body.replace(
        /<p class="inf-foot-line">[\s\S]*?<\/p>/,
        `<p class="inf-foot-line"><span class="inf-foot-ref"><span data-fact="project"><span class="inf-foot-v">${project}</span></span><span data-fact="lines"><span class="inf-foot-v">${lines}</span></span></span></p>`,
      ),
    );
  document.documentElement.style.zoom = "1.25";
  try {
    await expect.poll(place).toBe("beside");
    for (const { project, lines } of COUNT_UPDATES) {
      bridge.push("inf:cards", withCounts(project, lines));
      await expect
        .poll(() => inFrameTitled(`${TITLE} facts`, () => document.body.innerText))
        .toContain(project);
      await expect.poll(place).toBe("beside");
      const steady = await sampleSteady();
      expect(steady.replyDelta).toBe(0);
      expect(steady.flexValues).toHaveLength(1);
      expect(await facts()).toEqual({ cut: [], lines: 1 });
    }

    await page.viewport(440, 800);
    await expect.poll(place).toBe("above");
    expect((await facts()).cut).toEqual([]);
    expect((await sampleSteady()).replyDelta).toBe(0);

    await openSize();
    await expect.poll(place).toBe("beside");
    expect(await facts()).toEqual({ cut: [], lines: 1 });
    expect((await sampleSteady()).replyDelta).toBe(0);
  } finally {
    document.documentElement.style.zoom = "";
    await openSize();
    bridge.push("inf:cards", cards);
    await expect.poll(place).toBe("beside");
  }
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
