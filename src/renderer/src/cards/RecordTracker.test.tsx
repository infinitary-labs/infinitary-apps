import type { TaskDetail } from "@shared/tasks";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { LinkedText } from "./LinkedText";
import { RecordTracker } from "./RecordTracker";

// Every key names a task here, so a key left as text is left so by the row.
vi.mock("./taskLinks", () => ({
  useTaskLinks: () => ({ task: (key: string) => ({ id: "harbour-1", key }) }),
}));
vi.mock("./TaskKey", async () => {
  const { useTaskLinks } = await import("./taskLinks");
  return {
    KeyedText: ({ text }: { text: string }) => {
      const task = useTaskLinks(text).task(text);
      return <b data-task-key={task?.key}>{text}</b>;
    },
  };
});

const row = (externalRef?: string) =>
  renderToStaticMarkup(
    <RecordTracker detail={(externalRef ? { externalRef } : {}) as TaskDetail} />,
  );

it("the record's Tracker row", () => {
  expect(row()).toBe("");
  const address = "https://kata.example.com/harbour/issues/42";
  expect(row(address)).toContain(`<a href="${address}"`);
  expect(renderToStaticMarkup(<LinkedText text="HAR-1" />)).toContain("data-task-key");
  expect(row("HAR-1")).toContain(">HAR-1</div>");
  expect(row("HAR-1")).not.toContain("<a ");
});
