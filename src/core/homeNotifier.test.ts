import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { startHomeNotifier } from "./homeNotifier";
import type { WaitingCounts } from "./host";

/** The captain's ask: the notch's menu bar item hears how many decisions and notes wait, on each cards broadcast. */
describe("startHomeNotifier", () => {
  it("tells the host's waiting item the counts of each broadcast", () => {
    const told: WaitingCounts[] = [];
    const { notifier } = startHomeNotifier({
      host: {
        notifications: { supported: () => false, focused: () => true, show: () => {} },
        waiting: { show: (counts) => told.push(counts) },
      },
      settings: { getNotificationsEnabled: () => false },
      devices: {
        pushTargets: () => [],
        forgetPush: () => {},
        letterBoxes: () => [],
        noteLetterRead: () => {},
        takeLetter: () => undefined,
      } as never,
      relayUrl: "http://127.0.0.1:1",
      tasks: { get: () => undefined },
      repos: { get: () => undefined },
      cardStore: { messages: () => [] },
      board: () => ({ tasks: [], projects: [] }) as never,
      homeName: () => "Test Mac",
    });
    const ask = { id: "pick", label: "Pick" };
    notifier.observe([
      { id: "a", title: "A", actions: [ask] },
      { id: "b", title: "B", actions: [] },
      { id: "c", title: "C", actions: [] },
    ] as unknown as Card[]);
    expect(told).toEqual([{ decisions: 1, notes: 2 }]);
  });
});
