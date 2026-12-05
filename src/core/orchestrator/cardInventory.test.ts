import { cardInventory } from "@shared/cardInventory";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";

it("the approved Cards panel reads only open-card metadata and follows the released update", () => {
  const { make } = setup();
  const cards = make();
  try {
    const id = cards.addFirstmateCard({
      id: "review-launch",
      title: "Review the launch",
      body: "<p>The release is ready for review.</p>",
      actions: [{ id: "open", label: "Open", default: true }],
    });
    const first = cards.snapshot().find((card) => card.id === id);
    expect(first?.lifecycleId).toBeDefined();
    expect(first?.currentUpdateId).toBeDefined();
    expect(cardInventory(cards.ended.stack())).toEqual([
      { id, title: "Review the launch", viewed: false },
    ]);
    cards.seenUpdate(id, first?.lifecycleId as string, first?.currentUpdateId as string);
    expect(cardInventory(cards.ended.stack())).toEqual([
      { id, title: "Review the launch", viewed: true },
    ]);
    cards.setMinimized(id, true);
    expect(cardInventory(cards.ended.stack())).toEqual([
      { id, title: "Review the launch", viewed: true },
    ]);
    cards.addFirstmateCard({
      id,
      title: "Review the updated launch",
      body: "<p>The updated release is ready for review.</p>",
      actions: [{ id: "open", label: "Open", default: true }],
    });
    expect(cardInventory(cards.ended.stack())).toEqual([
      { id, title: "Review the updated launch", viewed: false },
    ]);
  } finally {
    cards.dispose();
  }
});

it("the approved Cards panel keeps multiple cards on one task and a taskless note", () => {
  const { make, tasks } = setup();
  seedTask(tasks, { id: "harbour", title: "Survey the harbour", status: "running" });
  const cards = make();
  try {
    const soundings = cards.addFirstmateCard({
      id: "soundings",
      title: "Review soundings",
      body: "<p>Soundings are ready.</p>",
      actions: [],
      taskId: "harbour",
    });
    const weather = cards.addFirstmateCard({
      id: "weather",
      title: "Review weather",
      body: "<p>The forecast is ready.</p>",
      actions: [],
      taskId: "harbour",
    });
    const announcement = cards.addFirstmateCard({
      id: "announcement",
      title: "Update available",
      body: "<p>An update is ready.</p>",
      actions: [],
    });
    expect(cardInventory(cards.ended.stack())).toEqual(
      expect.arrayContaining([
        { id: soundings, title: "Review soundings", viewed: false },
        { id: weather, title: "Review weather", viewed: false },
        { id: announcement, title: "Update available", viewed: false },
      ]),
    );
    expect(cardInventory(cards.ended.stack())).toHaveLength(3);
    cards.close(weather, { kind: "firstmate" });
    expect(cardInventory(cards.ended.stack()).map((card) => card.id)).not.toContain(weather);
  } finally {
    cards.dispose();
  }
});
