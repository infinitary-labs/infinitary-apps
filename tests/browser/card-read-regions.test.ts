import { expect, test } from "vitest";
import { readRegionsOf } from "../../src/renderer/src/cards/cardFind";

/**
 * Reading aloud reads a card's own words only (docs/read-aloud.md, "What it
 * reads"): a live card's title and body, a past card's title and body, never
 * a task record, the conversation or a thread shown in place of the body.
 */

const entry = (html: string): HTMLElement => {
  const element = document.createElement("div");
  element.innerHTML = html;
  document.body.append(element);
  return element;
};
const read = (element: HTMLElement) => [...readRegionsOf(element)].map((each) => each.textContent);

test("a live card is read by its title and body", () => {
  const live = entry(
    "<div data-card-surface><h2 data-card-title>Title</h2><div data-card-body>Body</div></div>",
  );
  expect(read(live)).toEqual(["Title", "Body"]);
  live.remove();
});

test("a past card is read by its title and body", () => {
  const past = entry("<div data-past-title>Past title</div><div data-card-body>Past body</div>");
  expect(read(past)).toEqual(["Past title", "Past body"]);
  past.remove();
});

test("a task record and a body showing the thread are not read", () => {
  const record = entry("<div data-record-title>Task</div><div data-card-body>Record rows</div>");
  expect(read(record)).toEqual([]);
  const threaded = entry(
    "<div data-card-surface><h2 data-card-title>Title</h2><div data-card-body><div data-thread-messages>Hi</div></div></div>",
  );
  expect(read(threaded)).toEqual(["Title"]);
  record.remove();
  threaded.remove();
});
