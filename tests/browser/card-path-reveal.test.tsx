import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, SHOWN_ENTRY } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The ask: "can we make it so infinitary allows me to click the dir?", about
 * the evidence folder a card named in mono. A path a card body or its thread
 * writes links once this computer's host says an item is there, and a click
 * or Enter on it asks the host to show it in its folder; a path with nothing
 * there stays words.
 */

const TITLE = "The pictures are saved";
const EVIDENCE = "/Users/sam/Library/Application Support/infinitary/crewmates/0a725227/evidence";
const REPORT = `${EVIDENCE}/report.pdf`;
const GONE = "/Users/sam/Library/Application Support/infinitary/old-run";
const BODY = `<p>I saved both pictures in <code class="inf-mono">${EVIDENCE}</code>.</p><p>The earlier run was in ${GONE}.</p>`;
const ANSWER = `The report is ${REPORT}, beside them.`;

const threadPath = () => document.querySelector<HTMLElement>(`${SHOWN_ENTRY} [data-thread-path]`);

test("a path in a card body and in its thread shows its item in its folder on a press", async () => {
  const home = subscribed(
    await seededHome({ title: TITLE, body: BODY, captain: "Where is the report?", answer: ANSWER }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  const there = new Set([EVIDENCE, REPORT]);
  bridge.answer("inf:app:local-paths", (written) => written.filter((path) => there.has(path)));
  bridge.answer("inf:app:reveal-path", { ok: true });
  await openSize();
  await openWindow(bridge);
  const bodyFrame = await bodyDrawn(TITLE);
  const frame = page.frameLocator(page.elementLocator(bodyFrame));

  await frame.getByRole("link", { name: EVIDENCE }).click();
  await expect.poll(() => bridge.requests("inf:app:reveal-path")).toEqual([[EVIDENCE]]);
  await expect.element(frame.getByRole("link", { name: GONE })).not.toBeInTheDocument();

  await expect.poll(() => threadPath()?.textContent).toBe(REPORT);
  threadPath()?.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:app:reveal-path")).toEqual([[EVIDENCE], [REPORT]]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
