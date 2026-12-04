import { WINDOW_RUN_WORDS, type WindowRunAsked } from "@shared/windowRun";
import { describe, expect, it } from "vitest";
import { type RunPage, WindowRuns } from "./windowRuns";

/**
 * A window command asked from outside goes to the shell page as one live
 * frame, and only that page's own answer, by the ask's id, resolves it.
 */
function page() {
  const sent: { channel: string; payload: WindowRunAsked }[] = [];
  const own: RunPage = {
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload: payload as WindowRunAsked }),
  };
  return { own, sent };
}

describe("window commands asked of the shell page", () => {
  it("sends the ask to the page and resolves with the page's answer for that id", async () => {
    const { own, sent } = page();
    const runs = new WindowRuns({ page: () => own });
    const asked = runs.ask({ kind: "run", command: "settings.open" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.channel).toBe("inf:keyboard:run-asked");
    expect(sent[0]?.payload.ask).toEqual({ kind: "run", command: "settings.open" });
    // An answer for another id, and one that is no answer, change nothing.
    runs.answered("other", { ran: false, message: "forged" });
    runs.answered(sent[0]?.payload.id ?? "", { ran: "yes" });
    runs.answered(sent[0]?.payload.id ?? "", { ran: true, message: "ran" });
    await expect(asked).resolves.toEqual({ ran: true, message: "ran" });
  });

  it("says there is no page to run it in when no window is open", async () => {
    const runs = new WindowRuns({ page: () => undefined });
    await expect(runs.ask({ kind: "list" })).rejects.toThrow(WINDOW_RUN_WORDS.noPage);
  });

  it("rejects an ask the page does not answer in time, and hears its late answer as nothing", async () => {
    const { own, sent } = page();
    let timeout: () => void = () => {};
    const runs = new WindowRuns({
      page: () => own,
      wait: (_ms, then) => {
        timeout = then;
      },
    });
    const asked = runs.ask({ kind: "run", command: "settings.open" });
    timeout();
    await expect(asked).rejects.toThrow(WINDOW_RUN_WORDS.noAnswer);
    runs.answered(sent[0]?.payload.id ?? "", { ran: true, message: "ran" });
  });
});
