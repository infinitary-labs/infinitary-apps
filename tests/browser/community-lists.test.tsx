import * as m from "@shared/i18n/messages.generated";
import type { ListedAddAnswer, ListedLook, Listing } from "@shared/listings";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { afterNextFrame, button, gone, held, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { foundIn, type SharedList } from "./sharedList";
import { openSize, openWindow } from "./window";

/**
 * Settings, Community's shared runbooks and panels (INF-17153's approved plan,
 * part community-lists): "States: loading, nothing listed yet, out of reach
 * with the last reading's age, already added, and Blocked by your
 * organization", its one search field, a row's details and Add's refusals;
 * and how Find opens on the newest and reads one kind on (INF-19239's
 * approved plan, "With thousands shared").
 * What the home answers is given here; tests/e2e/community-lists.spec.ts
 * drives the lists against a real home.
 */

const HOUR = 60 * 60 * 1000;

const item = (kind: Listing["kind"], id: string, change: Partial<Listing> = {}): Listing => ({
  id,
  kind,
  name: id.replaceAll("-", " "),
  description: `What ${id} is for.`,
  author: "ana-r",
  repository: "https://github.com/ana-r/desk",
  repositoryId: 123_456_789,
  folder: id,
  license: "MIT",
  versions: [
    { version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-12-20" },
    { version: "1.2.0", commit: "b".repeat(40), listedOn: "2026-12-24" },
  ],
  ...change,
});

const NOTES = item("runbook", "standup-notes", {
  name: "Standup notes",
  description: "Gathers what each task did yesterday into one morning note.",
});
const CLOCK = item("panel", "tokyo-clock", { name: "Tokyo clock", author: "sam-r" });
const LISTED = [
  NOTES,
  item("runbook", "gone-notes", { withdrawn: { reason: "harmful" } }),
  CLOCK,
  item("panel", "added-clock"),
  item("panel", "blocked-clock"),
  // Enough more that the panels run past one page of twenty.
  ...Array.from({ length: 28 }, (_, at) => item("panel", `world-clock-${at + 1}`)),
];

const ready = (listings: Listing[]): SharedList => ({
  state: "ready",
  readAt: Date.now(),
  listings,
  // The blocked one was added before its organization blocked it.
  added: ["added-clock", "blocked-clock"],
  blocked: ["blocked-clock"],
});

const list = (kind: "runbooks" | "panels") => shown(`[data-setting="community-${kind}"]`);
const row = (id: string) => shown(`[data-shared-item="${id}"]`);
const ids = () =>
  [...document.querySelectorAll<HTMLElement>("[data-shared-item]")].map(
    (one) => one.dataset.sharedItem,
  );
const active = () => document.activeElement as HTMLElement;
const heading = async (kind: "runbooks" | "panels") =>
  (await list(kind)).querySelector("section > :first-child")?.textContent;
const scrollerOf = (inside: HTMLElement): HTMLElement => {
  let box = inside.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (!box) throw new Error("Nothing around the field scrolls");
  return box;
};
/** The item whose row holds the focus. */
const focused = () => active().closest<HTMLElement>("[data-shared-item]")?.dataset.sharedItem;

test("Community lists what people share, in every state the list can be in", async () => {
  const bridge = fakeBridge(freshHome());
  const opened: string[] = [];
  bridge.answer("inf:app:open-external", (url) => {
    opened.push(url);
    return { ok: true };
  });
  let reading = held<SharedList>();
  bridge.answer("inf:settings:listings:find", async (ask) => foundIn(await reading.promise, ask));
  await openSize();
  await openWindow(bridge);
  const openCommunity = async () => {
    await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
    await userEvent.click(page.getByRole("tab", { name: "Community", exact: true }));
  };
  const leave = () => useShellStore.getState().setView("home");

  // Loading, with the links already there, on their own tab.
  await openCommunity();
  expect((await list("runbooks")).textContent).toContain("Reading the list…");
  expect((await list("panels")).textContent).toContain("Reading the list…");
  await shown('[data-setting="community-github"]');

  // Never read and out of reach: Try again asks once more, and the field takes the focus it leaves.
  reading.resolve({ state: "out-of-reach", readAt: null, listings: [] });
  const notice = await shown('[data-community-notice="out-of-reach"]');
  expect(notice.textContent).toContain(m.communityOutOfReachNever());
  expect((await list("runbooks")).textContent).toContain("Not read yet.");
  reading = held();
  button(notice, "Try again").click();
  await expect.poll(() => active().dataset.communityFind).toBe("");

  // Nothing listed yet.
  reading.resolve({ state: "ready", readAt: Date.now(), listings: [] });
  await gone("[data-community-notice]");
  expect((await list("runbooks")).textContent).toContain("No runbooks are shared yet.");
  expect((await list("panels")).textContent).toContain("No panels are shared yet.");

  // Opened again: the list asks for the newest, and draws who made each and which version Add takes.
  leave();
  reading = held();
  reading.resolve(ready(LISTED));
  await openCommunity();
  const notes = await row("standup-notes");
  expect(bridge.requests("inf:settings:listings:find")).toContainEqual([
    { words: "", each: true, read: "newest" },
  ]);
  expect(notes.textContent).toContain("Standup notes");
  expect(notes.textContent).toContain("by ana-r · v1.2.0");
  expect(notes.textContent).toContain(NOTES.description);
  // A listing taken back is not offered.
  expect(ids()).not.toContain("gone-notes");

  // Already added, and blocked: neither offers Add.
  const added = await row("added-clock");
  expect(added.textContent).toContain("Added");
  expect(added.querySelectorAll("button")).toHaveLength(1);
  const blocked = await row("blocked-clock");
  expect(blocked.textContent).toContain("Blocked by your organization");
  expect(blocked.querySelectorAll("button")).toHaveLength(1);
  (blocked.querySelector("button") as HTMLButtonElement).click();
  await shown('[data-shared-item="blocked-clock"] [data-shared-details="refused"]');
  expect(bridge.requests("inf:settings:listings:look")).toEqual([]);
  (blocked.querySelector("button") as HTMLButtonElement).click();

  // Find opens on six of each kind, and a list's last button opens that kind alone, by keys.
  const find = await shown("[data-community-find]");
  expect(await heading("runbooks")).toBe("Newest runbooks");
  expect(await heading("panels")).toBe("Newest panels");
  expect((await list("panels")).querySelectorAll("[data-shared-item]")).toHaveLength(6);
  expect((await list("runbooks")).textContent).not.toContain("Show");
  button(await list("panels"), "Show all 31 panels").focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(ids).toHaveLength(20);
  expect(active().getAttribute("value")).toBe("panel");
  expect(await heading("panels")).toBe("31 panels, newest first");
  await gone('[data-setting="community-runbooks"]');

  // Its next rows follow the ones drawn, and the first of them takes the focus.
  const before = ids();
  button(await list("panels"), "Show 11 more").focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(ids).toHaveLength(31);
  expect(ids().slice(0, 20)).toEqual(before);
  expect(new Set(ids()).size).toBe(31);
  await expect.poll(focused).toBe(ids()[20]);
  expect((await list("panels")).textContent).not.toContain("Show");

  // The kind stays while words are typed, and says so when it alone holds nothing.
  // Typed after scrolling on with the cursor left in the field, they bring back the whole field.
  find.focus();
  const scroller = scrollerOf(find);
  scroller.scrollTop = scroller.scrollHeight;
  await expect
    .poll(() => find.getBoundingClientRect().bottom)
    .toBeLessThan(scroller.getBoundingClientRect().top);
  await userEvent.keyboard("world");
  await expect.poll(() => heading("panels")).toBe("28 panels, best match first");
  expect(find.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    scroller.getBoundingClientRect().top,
  );
  await expect.poll(ids).toHaveLength(20);
  await userEvent.click(page.getByRole("radio", { name: "Runbooks", exact: true }));
  expect((await shown("[data-community-none]")).textContent).toBe("No runbooks match “world”.");
  await userEvent.click(page.getByRole("radio", { name: "All", exact: true }));
  await expect.poll(ids).toHaveLength(6);
  expect(await heading("panels")).toBe("Panels");

  // One field searches both lists, by every word, and Escape empties it.
  await userEvent.fill(find, "SAM-R clock");
  await expect.poll(ids).toEqual(["tokyo-clock"]);
  await gone('[data-setting="community-runbooks"]');
  await userEvent.fill(find, "receipts");
  expect((await shown("[data-community-none]")).textContent).toBe(
    "Nothing shared matches “receipts”.",
  );
  await userEvent.type(find, "{Escape}");
  await expect.poll(ids).toHaveLength(7);
  await shown('[data-settings-section="community"]');

  // A panel's details, by keys: what its files reach, its licence, its repository and the report form.
  bridge.answer(
    "inf:settings:listings:look",
    (): ListedLook => ({
      state: "panel",
      reach: {
        reads: ["tasks.board"],
        views: ["v_usage_v1"],
        integrations: [{ integration: "Linear", actions: ["list_issues"], why: "To count issues" }],
        storageBytes: 4096,
        moves: true,
        actions: ["theme"],
      },
    }),
  );
  const clock = await row("tokyo-clock");
  const door = clock.querySelector("button") as HTMLButtonElement;
  door.focus();
  await userEvent.keyboard("{Enter}");
  const details = await shown('[data-shared-details="panel"]');
  expect(door.getAttribute("aria-expanded")).toBe("true");
  const said = [...details.querySelectorAll("dt")].map((term) => [
    term.textContent,
    term.nextElementSibling?.textContent,
  ]);
  expect(said).toEqual([
    ["Reads", "Your tasks and the tokens each task used"],
    ["Uses", "Linear: list_issues. Why, in its words: “To count issues”"],
    ["Moves", "Your tasks when you click: queue, start and drop"],
    ["Changes", m.panelChangeTheme()],
    ["Keeps", "Up to 4 KB of data of its own"],
    ["License", "MIT"],
    ["Repository", "github.com/ana-r/desk"],
    ["", "Report"],
  ]);
  button(details, "github.com/ana-r/desk").click();
  button(details, "Report Tokyo clock").click();
  await expect
    .poll(() => opened)
    .toEqual([
      `https://github.com/ana-r/desk/tree/${"b".repeat(40)}/tokyo-clock`,
      "https://github.com/infinitary-labs/infinitary-apps/issues/new?template=listing-report.yml&listing=tokyo-clock&version=1.2.0",
    ]);
  // A search that still finds the row leaves its details as they are, and reads its files no second time.
  const looked = bridge.requests("inf:settings:listings:look").length;
  await userEvent.fill(find, "tokyo clock");
  await expect.poll(ids).toEqual(["tokyo-clock"]);
  expect(details.isConnected).toBe(true);
  expect(bridge.requests("inf:settings:listings:look")).toHaveLength(looked);
  await userEvent.fill(find, "");
  await expect.poll(ids).toHaveLength(7);

  // Escape closes the details alone, back on the row.
  button(details, "Report Tokyo clock").focus();
  await userEvent.keyboard("{Escape}");
  await gone("[data-shared-details]");
  expect(active()).toBe(door);
  await shown('[data-settings-section="community"]');

  // A runbook's files open as text; a picture is named.
  bridge.answer(
    "inf:settings:listings:look",
    (): ListedLook => ({
      state: "runbook",
      files: [
        { name: "guide.md", size: 27, text: "<b>Gather yesterday.</b> Now\n" },
        { name: "logo.png", size: 2048 },
      ],
    }),
  );
  (notes.isConnected ? notes : await row("standup-notes")).querySelector("button")?.click();
  const files = await shown('[data-shared-details="runbook"]');
  expect(files.textContent).toContain("Not shown as text: logo.png (2 KB).");
  const guide = button(files, "guide.md");
  guide.click();
  const reader = await shown("[data-runbook-reader]");
  expect(reader.querySelector("pre")?.textContent).toBe("<b>Gather yesterday.</b> Now\n");
  await userEvent.keyboard("{Escape}");
  await gone("[data-runbook-reader]");
  // The reader's Escape was its own: the details stay.
  await shown('[data-shared-details="runbook"]');
  await expect.poll(active).toBe(guide);

  // Files that did not come can be asked for again.
  bridge.answer(
    "inf:settings:listings:look",
    (): ListedLook => ({ state: "refused", why: "unfetched" }),
  );
  const notesDoor = (await row("standup-notes")).querySelector("button") as HTMLButtonElement;
  notesDoor.click();
  await gone("[data-shared-details]");
  notesDoor.click();
  const failed = await shown('[data-shared-details="refused"]');
  expect(failed.textContent).toContain("Its files could not be fetched. Try again later.");
  bridge.answer(
    "inf:settings:listings:look",
    (): ListedLook => ({
      state: "runbook",
      files: [{ name: "guide.md", size: 3, text: "ok\n" }],
    }),
  );
  button(failed, "Try again").click();
  await shown('[data-shared-details="runbook"]');
  expect(active()).toBe(notesDoor);

  // Add says why nothing is asked, for each reason, and gives focus back.
  const refusals: [Extract<ListedAddAnswer, { state: "refused" }>["why"], string][] = [
    ["withdrawn", "It is no longer shared."],
    ["moved", "The list now names other files for this version, so it cannot be added."],
    ["taken", "Something with this name is already here. Remove it first, then add this one."],
    ["unusable", "This version of Infinitary cannot add it."],
    ["blocked", "Blocked by your organization"],
  ];
  for (const [why, words] of refusals) {
    bridge.answer("inf:settings:listings:add", () => ({ state: "refused", why }) as const);
    const add = button(await row("tokyo-clock"), "Add Tokyo clock");
    add.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(async () => (await row("tokyo-clock")).querySelector('[role="alert"]')?.textContent)
      .toBe(words);
    await expect.poll(active).toBe(add);
  }
  expect(bridge.requests("inf:settings:listings:add").at(-1)).toEqual(["tokyo-clock"]);

  // An Add still under way keeps its row, and so its answer, through a search that finds it.
  const slow = held<ListedAddAnswer>();
  bridge.answer("inf:settings:listings:add", () => slow.promise);
  button(await row("tokyo-clock"), "Add Tokyo clock").click();
  await userEvent.fill(find, "tokyo");
  await expect.poll(ids).toEqual(["tokyo-clock"]);
  slow.resolve({ state: "refused", why: "moved" });
  await expect
    .poll(async () => (await row("tokyo-clock")).querySelector('[role="alert"]')?.textContent)
    .toBe("The list now names other files for this version, so it cannot be added.");
  await userEvent.fill(find, "");
  await expect.poll(ids).toHaveLength(7);

  // A person who went on while the files were fetched is not pulled to the card.
  const asking = held<ListedAddAnswer>();
  bridge.answer("inf:settings:listings:add", () => asking.promise);
  button(await row("tokyo-clock"), "Add Tokyo clock").click();
  await userEvent.click(page.getByRole("tab", { name: "General", exact: true }));
  asking.resolve({ state: "asking", cardId: "card-plugin-tokyo-clock" });
  await asking.promise;
  await afterNextFrame();
  await shown('[data-settings-section="general"]');

  // Out of reach after a reading: its age, and the rows it held.
  leave();
  reading = held();
  reading.resolve({ ...ready(LISTED), state: "out-of-reach", readAt: Date.now() - 3 * HOUR });
  await openCommunity();
  expect((await shown('[data-community-notice="out-of-reach"]')).textContent).toContain(
    "Could not reach the list. Last read: 3 hours ago.",
  );
  await row("tokyo-clock");

  // A list only a newer version reads.
  leave();
  reading = held();
  reading.resolve({ ...ready(LISTED), state: "unreadable" });
  await openCommunity();
  expect((await shown('[data-community-notice="unreadable"]')).textContent).toContain(
    m.communityUnreadable(),
  );
});
