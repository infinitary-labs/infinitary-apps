import type { ShareChoices } from "@shared/cardLinks";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { type Answer, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { pickFromCardMenu, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on a slow network, almost every action i
 * take has a delay": the posts switch turns at the press (docs/card-links.md, "Preview in posts and chats"), and one
 * the first mate's computer would not make holds back no Create link pressed meanwhile, nor costs the link its preview.
 */

const TITLE = "Checkout rounds tax twice";
const PATH = "/Users/sam/Projects/print-shop/src/cart/checkout.ts";
const REFUSED = "The switch could not be saved.";
/** Well under what Create link waits for a picture that never comes (`LINK_PREVIEW_WAIT_MS`, 3 s). */
const AT_ONCE = { timeout: 1_500 };
const pictureOf = (choices: ShareChoices) => `picture under ${choices.name ?? "no name"}`;

/**
 * The Share panel over a home that holds a press of the posts switch until the test answers it, and its first
 * picture of a named link until the test draws it.
 */
async function openShare() {
  const home = subscribed(await seededHome({ title: TITLE, path: PATH }));
  const bridge = fakeBridge(home);
  bridge.answer("inf:card-links:card", { shareable: true, closed: false });
  bridge.answer("inf:cards:seen-update", { ok: true });
  const built = home["inf:card-links:preview"] as Extract<
    Answer<"inf:card-links:preview">,
    (...args: never[]) => unknown
  >;
  // The seed's core built the page before any choice; a name typed since comes back with it, as from the home.
  bridge.answer("inf:card-links:preview", async (cardId, choices, look) => {
    const answer = await built(cardId, null, { ...look, style: "" });
    return answer.ok && choices ? { ...answer, preview: { ...answer.preview, choices } } : answer;
  });
  const drawn = deferred<void>();
  bridge.answer("inf:card-links:post", async (_cardId, choices) => {
    if (choices.name) await drawn.promise;
    return {
      offered: true,
      on: true,
      id: pictureOf(choices),
      title: TITLE,
      description: "",
      picture: "",
    };
  });
  const answer = deferred<{ ok: true }>();
  bridge.answer("inf:card-links:post-switch", () => answer.promise);
  bridge.answer("inf:card-links:create", { ok: false, refusal: "unreachable" });
  await openSize();
  await openWindow(bridge);
  await stageAtRest();
  await pickFromCardMenu(m.cardShareOpen());
  const dialog = page.getByRole("dialog", { name: m.cardShareTitle(), exact: true });
  const posts = dialog.getByRole("switch", { name: m.cardSharePosts() });
  await expect.element(posts).toBeChecked();
  return {
    dialog,
    posts,
    create: dialog.getByRole("button", { name: m.cardShareCreate() }),
    draw: () => drawn.resolve(),
    refuse: () => answer.reject(new Error(REFUSED)),
    asks: () => bridge.requests("inf:card-links:post").length,
    /** The picture each Create link sent. */
    sent: () => bridge.requests("inf:card-links:create").map(([, , look]) => look.post),
  };
}

test("a refused posts switch lets a Create link pressed meanwhile go on at once, with its preview", async () => {
  const { dialog, posts, create, refuse, sent } = await openShare();
  await posts.click();
  await expect.element(posts).not.toBeChecked();
  await create.click();
  expect(sent()).toEqual([]);
  refuse();
  await expect.poll(sent, AT_ONCE).toEqual(["picture under no name"]);
  await expect.element(posts).toBeChecked();
  await expect.element(dialog.getByRole("alert").getByText(REFUSED)).toBeVisible();
});

test("a refused posts switch asks again for the picture of a name typed just before it", async () => {
  const { dialog, posts, create, draw, refuse, asks, sent } = await openShare();
  const before = asks();
  await dialog.getByRole("textbox", { name: m.cardShareName() }).fill("Ana");
  await posts.click();
  await create.click();
  // The picture asked for before the press comes while the switch is out, so it says nothing of either.
  await expect.poll(asks).toBeGreaterThan(before);
  draw();
  refuse();
  await expect.poll(sent, AT_ONCE).toEqual(["picture under Ana"]);
});
