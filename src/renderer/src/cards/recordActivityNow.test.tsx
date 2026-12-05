// The approved plan's two record checks: a part whose parent the task list
// holds reads no parent record, and Activity starts with Now only while the
// task is active.
import type { TaskDetail } from "@shared/tasks";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", { infinitary: { plugins: { read: async () => [] } } });
vi.mock("../plugins/reads/appExecutor", () => ({
  appReadExecutor: () => ({ subscribe: vi.fn() }),
}));

const { ActivityNow, watchParentRecord } = await import("./RecordCard");

describe("a part's parent key", () => {
  const subscribe = vi.fn((_name: string, _args: unknown, _listener: unknown) => () => {});
  it("reads no parent record where the task list holds the parent", () => {
    subscribe.mockClear();
    const stop = watchParentRecord("t-parent", "SCR-1", true, { subscribe } as never, () => {});
    expect(subscribe).not.toHaveBeenCalled();
    expect(stop).toBeUndefined();
  });
  it("waits for the list before reading, then reads the parent's record when the list lacks it", () => {
    subscribe.mockClear();
    watchParentRecord("t-parent", undefined, false, { subscribe } as never, () => {});
    expect(subscribe).not.toHaveBeenCalled();
    const keys: string[] = [];
    watchParentRecord("t-parent", undefined, true, { subscribe } as never, (key) => keys.push(key));
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe.mock.calls[0]?.slice(0, 2)).toEqual(["tasks.detail", { id: "t-parent" }]);
    const listener = subscribe.mock.calls[0]?.[2] as { onValue: (v: unknown) => void };
    listener.onValue({ key: "SCR-9" } as TaskDetail);
    expect(keys).toEqual(["SCR-9"]);
  });
});

describe("the Now row on Activity", () => {
  const now = { text: "Running the unit tests", at: Date.now() - 60_000 };
  const draw = (status: TaskDetail["status"], quiet = false) =>
    renderToStaticMarkup(
      <ActivityNow
        detail={{ status }}
        now={now}
        quiet={quiet}
        taskId="t1"
        clock={Date.now()}
        onOpenChange={() => {}}
      />,
    );
  it("draws the crewmate's current step while the task is active", () => {
    const html = draw("active");
    expect(html).toContain("data-record-now");
    expect(html).toContain("Running the unit tests");
  });
  it("draws nothing for a closed task, an unstarted one or a parent that does no work", () => {
    expect(draw("done")).toBe("");
    expect(draw("dropped")).toBe("");
    expect(draw("open")).toBe("");
    expect(draw("active", true)).toBe("");
  });
});
