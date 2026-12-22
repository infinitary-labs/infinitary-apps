import type { TaskDetail } from "@shared/tasks";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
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

describe("the record's Tracker row", () => {
  it("draws nothing for a task with no reference", () => {
    expect(row()).toBe("");
  });

  it("links a web address", () => {
    const address = "https://kata.example.com/harbour/issues/42";
    expect(row(address)).toContain(`<a href="${address}"`);
  });

  it("leaves a reference spelled like a task key as text", () => {
    expect(renderToStaticMarkup(<LinkedText text="HAR-1" />)).toContain("data-task-key");
    expect(row("HAR-1")).toContain(">HAR-1</div>");
    expect(row("HAR-1")).not.toContain("<a ");
  });
});
