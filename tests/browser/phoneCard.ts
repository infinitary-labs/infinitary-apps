import type { ThisMac } from "@shared/devices";
import { expect } from "vitest";
import { page } from "vitest/browser";
import { afterNextFrame } from "./devicesTab";
import { inShown, shownEntry } from "./stack";

/** What the phone layout's browser tests share: a paired phone's window, its long merge card and the card's edges as its bars move. */

export const PHONE = { width: 393, height: 852 };

export const PAIRED = {
  role: "view",
  name: "Studio Mac",
  address: "localhost:47624",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1,
  caughtUp: 0,
} satisfies ThisMac;

export const one = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`The window drew no ${selector}`);
  return found;
};

export const button = (name: string) => page.getByRole("button", { name, exact: true });

export const cardTitle = () => shownEntry()?.querySelector("[data-card-title]")?.textContent;

export const MERGE = "fix(merge): read risk limits and review conditions together";

export const paragraph = (n: number) =>
  `<p>Paragraph ${n}. A merge direction can hold two risk rules, so a change that meets either one goes on without asking, and one that meets neither still asks. The reading keeps each rule whole and names the one it used.</p>`;

export const WORDS = Array.from({ length: 18 }, (_, index) => paragraph(index + 1)).join("");

export const rect = (selector: string) => inShown(selector).getBoundingClientRect();

export const scroller = () => inShown("[data-card-body]");

/** The shown card as it is drawn now: its scroller reaches past it, under the page's bars. */
export function cardEdges(): { top: number; bottom: number } {
  const plate = inShown("[data-card-plate]");
  const drawn = window.getComputedStyle(plate, "::before");
  const box = plate.getBoundingClientRect();
  return {
    top: box.top + plate.clientTop + Number.parseFloat(drawn.top),
    bottom: box.bottom - plate.clientTop - Number.parseFloat(drawn.bottom),
  };
}

export const reading = () => document.documentElement.hasAttribute("data-phone-reading");

/** Once the bars have gone or come back all the way. */
export async function barsStill(): Promise<void> {
  await afterNextFrame();
  await expect
    .poll(() => document.getAnimations().filter((each) => each instanceof CSSTransition).length)
    .toBe(0);
}

/** A tap on the card's top line, which brings the bars back. */
export async function barsBack(): Promise<void> {
  inShown("[data-card-head]").click();
  await barsStill();
  expect(reading()).toBe(false);
}

export async function scrolledTo(top: number): Promise<void> {
  scroller().scrollTop = top;
  await afterNextFrame();
}
