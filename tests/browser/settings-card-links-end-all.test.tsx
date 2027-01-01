import type { CardLinkView } from "@shared/cardLinks";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The ask (issue #3395): Settings ends every shared link at once, instead of one by one. It asks first, since ending
 * a link deletes its card, votes and notes. For the same reason it ends only the links its question asked about
 * (docs/card-links.md, "Open links").
 */

const DAY_MS = 86_400_000;

const openLink = (id: string): CardLinkView => ({
  id,
  cardId: `card-${id}`,
  title: `Card ${id}`,
  url: `https://share.example/c/${id}#key-of-${id}`,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  expiresAt: Date.now() + 7 * DAY_MS,
  version: 1,
  changed: false,
  decided: false,
  showDecision: false,
});

test("End all links asks first, ends only the links it asked about, and keeps the ones the share service could not end", async () => {
  const bridge = fakeBridge(freshHome());
  let links = ["one", "two", "three"].map(openLink);
  let reachable = false;
  const view = () => ({
    disabled: false,
    links,
    allowance: { inUse: links.length, links: 10, days: 30 },
  });
  const hold = (next: CardLinkView[]) => {
    links = next;
    bridge.push("inf:card-links", view());
  };
  bridge.answer("inf:card-links:get", view);
  bridge.answer("inf:card-links:end", (id) => {
    if (id === "two" && !reachable) return { ok: false, refusal: "unreachable" };
    const left = links.filter((link) => link.id !== id);
    // Another computer makes a link as "five" ends, with "six" still to go.
    hold(id === "five" ? [...left, openLink("late")] : left);
    return { ok: true };
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  const endAll = page.getByRole("button", {
    name: m.settingsSharingCardLinksEndAll(),
    exact: true,
  });
  const question = page.getByRole("group", {
    name: m.settingsSharingCardLinksEndAll(),
    exact: true,
  });
  const keep = question.getByRole("button", { name: m.settingsRunbooksRemoveKeep(), exact: true });
  const ended = () => bridge.requests("inf:card-links:end").map(([id]) => id);

  // Section: the question starts on Keep, and Enter or Escape there ends nothing and stays in Settings.
  await endAll.click();
  await expect
    .element(question)
    .toHaveTextContent(m.settingsSharingCardLinksEndAllQuestion({ count: 3 }));
  await expect.element(keep).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(question).not.toBeInTheDocument();
  await expect.element(endAll).toHaveFocus();
  await endAll.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(question).not.toBeInTheDocument();
  await expect.element(endAll).toBeVisible();
  expect(ended()).toEqual([]);

  // Section: a link made elsewhere while the question shows takes the question back and ends nothing; so does one
  // ended elsewhere, and one of each, which leaves the count the question named unchanged.
  for (const elsewhere of [
    ["one", "two", "three", "four"],
    ["one", "two", "four"],
    ["one", "two", "three"],
  ]) {
    await endAll.click();
    await expect.element(question).toBeVisible();
    hold(elsewhere.map(openLink));
    await expect.element(question).not.toBeInTheDocument();
    await expect.element(endAll).toHaveFocus();
  }
  expect(ended()).toEqual([]);

  // Section: a link the service cannot be reached to end stops the rest, which stay listed with the reason.
  await endAll.click();
  await question.getByRole("button", { name: m.settingsSharingCardLinksEndAll() }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(m.cardShareRefusedUnreachable());
  expect(ended()).toEqual(["one", "two"]);
  await expect.element(page.getByText("Card two", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Card three", { exact: true })).toBeVisible();

  // Section: once the service answers, the same press ends them all.
  reachable = true;
  await endAll.click();
  await question.getByRole("button", { name: m.settingsSharingCardLinksEndAll() }).click();
  await expect.element(page.getByText(m.settingsSharingCardLinksNone())).toBeVisible();
  expect(ended()).toEqual(["one", "two", "two", "three"]);
  expect(links).toEqual([]);
  await expect.element(endAll).not.toBeInTheDocument();

  // Section: a link made elsewhere while the others are being ended stays open.
  hold(["five", "six"].map(openLink));
  await endAll.click();
  await question.getByRole("button", { name: m.settingsSharingCardLinksEndAll() }).click();
  await expect.element(question).not.toBeInTheDocument();
  await expect.element(page.getByText("Card late", { exact: true })).toBeVisible();
  expect(ended()).toEqual(["one", "two", "two", "three", "five", "six"]);
  expect(links.map(({ id }) => id)).toEqual(["late"]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
