import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

// #1753: the overflow search makes one choice through the same writer as a visible pill.
test("project search picks once per Enter or click and never on composition or a stale result", async () => {
  const projects =
    "tide-pool ember fern sunroom birch-notes cobalt paper-fox brass juniper dune glow-worm atlas-mill flax poppy chalk-dock tide-clock tide-glass".split(
      " ",
    );
  const home = subscribed(await seededHome(projects));
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The seeded home read no board");
  const bridge = fakeBridge(home);
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  await openSize();
  await openWindow(bridge);
  const { projectFocus } = await import("../../src/renderer/src/app/projectFocus");
  const pick = vi.spyOn(projectFocus, "pick");
  const projectId = (name: string) => board.projects.find((project) => project.name === name)?.id;
  const glass = projectId("tide-glass");
  const pool = projectId("tide-pool");
  expect(glass).toBeDefined();
  expect(pool).toBeDefined();
  const search = async () => {
    await page.getByRole("button", { name: /Focus on a project:/ }).click();
    await page.getByRole("button", { name: /more projects/ }).click();
    const field = page.getByRole("combobox", { name: /Search all projects/ });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("tide");
    return field;
  };
  try {
    await expect.poll(() => projectFocus.state().shown).toBe(true);
    const field = await search();
    field
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("option", { name: /tide-clock/ }))
      .toHaveAttribute("aria-selected", "true");
    // The clock disappeared, so the glass now in its slot must not inherit Enter.
    bridge.push("inf:tasks", {
      ...board,
      seq: board.seq + 1,
      projects: board.projects.filter((p) => p.name !== "tide-clock"),
    });
    await expect.element(page.getByRole("option", { name: /tide-clock/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(pick).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(pick.mock.calls).toEqual([[glass]]);
    await search();
    await page.getByRole("option", { name: /tide-pool/ }).click();
    expect(pick.mock.calls).toEqual([[glass], [pool]]);

    const prefs = home["inf:shell:preferences"];
    if (!prefs || typeof prefs === "function") throw new Error("The home has no preferences");
    bridge.push("inf:shell:preferences", {
      ...prefs,
      appearance: { ...prefs.appearance, language: "ar" },
    });
    await expect.poll(() => document.documentElement.dir).toBe("rtl");
    const closed = () => document.querySelector<HTMLButtonElement>("[data-project-focus-pill]");
    await expect.poll(closed).not.toBeNull();
    await userEvent.click(closed() as HTMLButtonElement);
    const more = () => document.querySelector<HTMLButtonElement>("[data-project-focus-more]");
    await expect
      .poll(() => more()?.parentElement?.getBoundingClientRect().right)
      .toBeLessThan(window.innerWidth);
    await userEvent.click(more() as HTMLButtonElement);
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.poll(closed).not.toBeNull();

    // Without overflow, the original radio group is the only picker.
    bridge.push("inf:tasks", {
      ...board,
      seq: board.seq + 2,
      projects: board.projects.filter((p) => p.id === pool || p.id === glass),
    });
    await userEvent.click(closed() as HTMLButtonElement);
    await expect
      .poll(() => document.querySelectorAll('[data-project-focus="open"] [role=radio]').length)
      .toBe(3);
    expect(more()).toBeNull();
    expect(document.querySelector("[data-project-focus] input")).toBeNull();
    expect([...new Set(bridge.unanswered)]).toEqual([]);
  } finally {
    pick.mockRestore();
  }
});
