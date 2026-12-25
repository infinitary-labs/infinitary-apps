import { invokeContract } from "@shared/ipc";
import { STAR_PAGE_URL } from "@shared/releaseTracking";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerHere, answersHere, HOST_NOT_ANSWERED_HERE, type StandInContext } from "./standIns";

/**
 * From the careful review of the browser door (its keyboard-save-in-browser
 * finding): every request the desktop program answers for its window is
 * answered in the browser page, or named with where the browser window
 * leaves it, so a new one cannot reach a browser as a refusal that names
 * a channel.
 */
describe("the desktop program's requests in a browser", () => {
  const hostChannels = Object.entries(invokeContract)
    .filter(([, contract]) => (contract as { surface?: string }).surface === "host")
    .map(([channel]) => channel);

  it("are each answered in the page or named as never reached there", () => {
    const undecided = hostChannels.filter(
      (channel) => !answersHere(channel) && !(channel in HOST_NOT_ANSWERED_HERE),
    );
    expect(undecided).toEqual([]);
  });

  it("names none the page answers, nor one the program no longer has", () => {
    const named = Object.keys(HOST_NOT_ANSWERED_HERE);
    expect(named.filter((channel) => answersHere(channel))).toEqual([]);
    expect(named.filter((channel) => !hostChannels.includes(channel))).toEqual([]);
  });
});

describe("the project's page opened from a paired browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  // docs/release-notes.md, "The star ask": opening that address from any window is recorded on the
  // first mate's computer, so its notes stop asking. No other link says anything to it.
  it("is recorded by the first mate, and another link is not", () => {
    const opened: string[] = [];
    vi.stubGlobal("window", { open: (url: string) => opened.push(url) });
    const asked: string[] = [];
    const context: StandInContext = {
      system: "mac",
      push: () => {},
      thisMac: () => null,
      appVersion: "0.0.0",
      leave: () => {},
      ask: async (channel) => asked.push(channel),
    };
    answerHere("inf:app:open-external", ["https://docs.example.com/tides"], context);
    expect(asked).toEqual([]);
    answerHere("inf:app:open-external", [STAR_PAGE_URL], context);
    expect(asked).toEqual(["inf:star:opened"]);
    expect(opened).toEqual(["https://docs.example.com/tides", STAR_PAGE_URL]);
  });
});
