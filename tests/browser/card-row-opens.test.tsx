import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { RecordCard } from "../../src/renderer/src/cards/RecordCard";
import { CREWMATE_FILES_TASK as TASK_ID } from "../fixtures/crewmateTabFiles";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";

// A Cards row on a task's record opens its open card where it is: when this
// window does not hold the card yet it reads the cards again once, and when
// the card is still missing the record says so instead of doing nothing.

const noPress = vi.hoisted(() => (_id: string, _value: unknown) => {});
const frame = vi.hoisted(() => ({ press: noPress }));

vi.mock("../../src/renderer/src/plugins/frames/FrameMount", async (original) => ({
  ...(await original<typeof import("../../src/renderer/src/plugins/frames/FrameMount")>()),
  FrameMount: (props: { spec: { onAction: (id: string, value: unknown) => void } }) => {
    frame.press = props.spec.onAction;
    return null;
  },
}));

const NOTE: Card = {
  id: "fork-14-card",
  author: "firstmate",
  priority: 10,
  status: "ready",
  title: "Latest upstream release is in the fork",
  meta: "firstmate",
  body: "",
  actions: [],
  createdAt: 0,
};

async function recordOf(taskId: string, cards: TaskDetail["cards"]) {
  const home = await seededHome();
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  const detail = { ...(await detailOf(TASK_ID)), id: taskId, cards };
  return { ...home, "inf:tasks:detail": () => detail };
}

const row = (id: string): TaskDetail["cards"][number] => ({
  id,
  kind: "note",
  title: "Latest upstream release is in the fork",
  state: "open",
  at: 0,
});

function mount(taskId: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(
    <RecordCard
      taskId={taskId}
      theme="dark"
      onDrawn={() => {}}
      onPicture={() => {}}
      view="cards"
    />,
  );
  return {
    host,
    stop: () => {
      root.unmount();
      host.remove();
    },
  };
}

const pressRow = (id: string) => frame.press("open-card", { id });
const pressUntilSaid = (host: HTMLElement, id: string) =>
  expect
    .poll(() => {
      pressRow(id);
      return unavailable(host)?.textContent;
    })
    .toBe(m.cardRecordCardUnavailable());
const unavailable = (host: HTMLElement) => host.querySelector("[data-card-unavailable]");

test("an open card this window does not hold yet is read for again, brought forward, and a still-missing one is said so and clears on the next success", async () => {
  const home = await recordOf(TASK_ID, [row(NOTE.id)]);
  let held: Card[] = [];
  const bridge = fakeBridge({ ...home, "inf:cards:list": () => held });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  useShellStore.getState().applyCards([]);
  const view = mount(TASK_ID);
  try {
    await expect.poll(() => frame.press !== noPress).toBe(true);

    // Still missing after the read: the record says so.
    await pressUntilSaid(view.host, NOTE.id);
    expect(bridge.requests("inf:cards:list").length).toBeGreaterThan(0);

    // The read now holds it: it comes forward and the line clears.
    held = [NOTE];
    pressRow(NOTE.id);
    await expect.poll(() => unavailable(view.host)).toBeNull();
    await expect
      .poll(() => useShellStore.getState().cards.map((card) => card.id))
      .toEqual([NOTE.id]);
  } finally {
    view.stop();
  }
});

test("the unavailable line belongs to the record it was said on", async () => {
  const home = await recordOf(TASK_ID, [row(NOTE.id)]);
  const bridge = fakeBridge({ ...home, "inf:cards:list": () => [] });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  useShellStore.getState().applyCards([]);
  const first = mount(TASK_ID);
  try {
    await expect.poll(() => frame.press !== noPress).toBe(true);
    await pressUntilSaid(first.host, NOTE.id);
  } finally {
    first.stop();
  }
  const otherHome = await recordOf("another-task", [row(NOTE.id)]);
  Object.defineProperty(window, "infinitary", {
    configurable: true,
    value: fakeBridge({ ...otherHome, "inf:cards:list": () => [] }).api,
  });
  const other = mount("another-task");
  try {
    await expect.poll(() => other.host.querySelector("[data-record-body]")).not.toBeNull();
    expect(unavailable(other.host)).toBeNull();
  } finally {
    other.stop();
  }
});
