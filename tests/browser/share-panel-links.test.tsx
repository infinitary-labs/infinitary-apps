import type { CardLinkView } from "@shared/cardLinks";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type Answer, fakeBridge } from "./bridge";
import { clipboard } from "./devicesTab";
import { seededHome, subscribed } from "./freshHome";
import { pickFromCardMenu, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The ask (issue #3395): a new link is on the clipboard at once and its address can be selected, and a person whose
 * free links are all in use ends one in the Share panel instead of being sent to Settings. What the panel says stays
 * true as links change: its advice to end one, and Copied. Shift+Tab stays inside it (`useModalKeys`).
 */

const TITLE = "Checkout rounds tax twice";
const PATH = "/Users/sam/Projects/print-shop/src/cart/checkout.ts";
const DAY_MS = 86_400_000;
const FREE_LINKS = 3;

const openLink = (id: string, title: string): CardLinkView => ({
  id,
  cardId: `card-${id}`,
  title,
  url: `https://share.example/c/${id}#key-of-${id}`,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  expiresAt: Date.now() + 7 * DAY_MS,
  version: 1,
  changed: false,
  decided: false,
  showDecision: false,
});

// The page's own clipboard is the prototype's; the stand-in shadows it.
afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

test("at the limit the Share panel ends another link in place, and a new link is copied and can be selected", async () => {
  const home = subscribed(await seededHome({ title: TITLE, path: PATH }));
  const bridge = fakeBridge(home);
  let links = [
    openLink("one", "Pick the spring header"),
    openLink("two", "Fix the flaky login test"),
    openLink("three", "Weekly numbers"),
  ];
  let made = 0;
  const view = () => ({
    disabled: false,
    links,
    allowance: { inUse: links.length, links: FREE_LINKS, days: 7, grows: Date.now() + 5 * DAY_MS },
  });
  const hold = (next: CardLinkView[]) => {
    links = next;
    bridge.push("inf:card-links", view());
  };
  bridge.answer("inf:card-links:get", view);
  bridge.answer("inf:card-links:card", { shareable: true, closed: false });
  bridge.answer("inf:cards:seen-update", { ok: true });
  // The home built the page before any choice and under the seed's look; the window's card stylesheet changes only how
  // the frame draws it. A later preview names the card's open link, as the core's does.
  const built = home["inf:card-links:preview"] as Extract<
    Answer<"inf:card-links:preview">,
    (...args: never[]) => unknown
  >;
  bridge.answer("inf:card-links:preview", async (cardId, choices, look) => {
    const answer = await built(cardId, null, { ...look, style: "" });
    if (!answer.ok) return answer;
    const link = links.find((one) => one.title === TITLE);
    return {
      ok: true,
      preview: {
        ...answer.preview,
        choices: choices ?? answer.preview.choices,
        ...(link ? { link } : {}),
      },
    };
  });
  // This home has no share service to ask, so it offers no preview for posts.
  bridge.answer("inf:card-links:post", { offered: false });
  bridge.answer("inf:card-links:create", () => {
    if (links.length >= FREE_LINKS) return { ok: false, refusal: "open-links" };
    made += 1;
    const link = openLink(`new-${made}`, TITLE);
    hold([...links, link]);
    return { ok: true, link };
  });
  // The service now holds a preview for posts, so the address carries the code that opens it (`CardLinkView.preview`).
  bridge.answer("inf:card-links:update", (id) => {
    const link: CardLinkView = {
      ...openLink(id, TITLE),
      url: `https://share.example/c/${id}/post-code#key-of-${id}`,
      version: 2,
      preview: "kept",
    };
    hold(links.map((one) => (one.id === id ? link : one)));
    return { ok: true, link };
  });
  bridge.answer("inf:card-links:end", (id) => {
    hold(links.filter((link) => link.id !== id));
    return { ok: true };
  });
  const copied = clipboard();
  await openSize();
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
  await stageAtRest();

  await pickFromCardMenu(m.cardShareOpen());
  const dialog = page.getByRole("dialog", { name: m.cardShareTitle(), exact: true });
  const open = dialog.getByRole("list", { name: m.settingsSharingCardLinks(), exact: true });
  const create = dialog.getByRole("button", { name: m.cardShareCreate(), exact: true });

  // Section: every free link is in use, so the panel lists them; a refused press says to end one here.
  await expect.element(open).toBeVisible();
  expect(open.getByRole("listitem").elements()).toHaveLength(FREE_LINKS);
  await create.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent(m.cardShareRefusedOpenLinksHere());
  expect(copied.written).toEqual([]);

  // Section: a link ended in another window makes room, so the advice goes; at the limit again, a press brings it back.
  const atLimit = links;
  hold(atLimit.filter((link) => link.id !== "three"));
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(open).not.toBeInTheDocument();
  hold(atLimit);
  await expect.element(open).toBeVisible();
  await create.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent(m.cardShareRefusedOpenLinksHere());

  // Section: ending one makes room, puts the list away and leaves focus on Create link.
  await open
    .getByRole("listitem")
    .filter({ hasText: "Fix the flaky login test" })
    .getByRole("button", { name: m.cardShareEnd(), exact: true })
    .click();
  await expect.element(open).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  expect(bridge.requests("inf:card-links:end")).toEqual([["two"]]);
  await expect.element(create).toHaveFocus();

  // Section: the new link is copied as it is made, the button says so, and the list stays away at the limit.
  await userEvent.keyboard("{Enter}");
  const address = dialog.getByText("https://share.example/c/new-1#key-of-new-1", { exact: true });
  await expect.element(address).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: m.cardShareCopied(), exact: true }))
    .toHaveFocus();
  expect(copied.written).toEqual(["https://share.example/c/new-1#key-of-new-1"]);
  await expect.element(open).not.toBeInTheDocument();

  // Section: one press selects the whole address, and it stays selected once the window has settled its focus.
  await address.click();
  await stageAtRest();
  expect(String(getSelection())).toBe("https://share.example/c/new-1#key-of-new-1");
  expect(document.activeElement).toBe(dialog.element());

  // Section: Shift+Tab from there goes to the panel's last control, never to the window behind.
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect
    .element(dialog.getByRole("button", { name: m.cardShareCopied(), exact: true }))
    .toHaveFocus();

  // Section: Update link changes the address, which is not copied yet, so Copied turns back into Copy link.
  await dialog.getByRole("textbox", { name: m.cardShareHideWords(), exact: true }).fill("tax");
  await userEvent.keyboard("{Enter}");
  await dialog.getByRole("button", { name: m.cardShareUpdate(), exact: true }).click();
  await expect
    .element(
      dialog.getByText("https://share.example/c/new-1/post-code#key-of-new-1", { exact: true }),
    )
    .toBeVisible();
  const copy = dialog.getByRole("button", { name: m.cardShareCopyLink(), exact: true });
  await expect.element(copy).toHaveFocus();
  expect(copied.written).toEqual(["https://share.example/c/new-1#key-of-new-1"]);

  // Section: a clipboard that refuses the write leaves Copy link to press, never a false Copied.
  await dialog.getByRole("button", { name: m.cardShareEnd(), exact: true }).click();
  await expect.element(create).toHaveFocus();
  copied.refuse();
  await create.click();
  await expect.element(copy).toHaveFocus();
  await copy.click();
  await expect
    .element(dialog.getByRole("button", { name: m.cardShareCopied(), exact: true }))
    .toBeVisible();
  expect(copied.written.at(-1)).toBe("https://share.example/c/new-2#key-of-new-2");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
