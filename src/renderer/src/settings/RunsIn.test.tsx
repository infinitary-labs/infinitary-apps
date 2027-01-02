import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import type { RunsIn } from "@shared/runsIn";
import type { DeviceSignIns } from "@shared/signIns";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { markedComputer, RunsInControl, RunsInNeeds } from "./RunsIn";

/**
 * Runs in marks each container app not installed or not running on the
 * project's chosen computer, and none for Automatic or a computer out of
 * reach (the captain's answer to INF-19653's review question, INF-18976).
 * INF-18978's goal gives Linux and macOS guests only "on a Mac with Apple silicon".
 * WSL and Hyper-V are for "a project on a Windows PC" (INF-18979), so a computer
 * that says it is none does not show them.
 */
const project = (runsOn: string | null, runsIn: string | null = null) =>
  ({ id: "r", name: "website", kind: "project", runsIn, runsOn }) as unknown as RepoView;
const mini: DeviceSignIns = {
  deviceId: "mini",
  name: "Mac mini",
  onThisMac: false,
  reach: "in-reach",
  signIns: null,
};

describe("Runs in's options", () => {
  const drawn = (apps: Parameters<typeof RunsInControl>[0]["apps"], runsIn: string | null = null) =>
    renderToStaticMarkup(
      <RunsInControl repo={project(null, runsIn)} apps={apps} onChoose={() => {}} />,
    );
  const labels = (
    apps: Parameters<typeof RunsInControl>[0]["apps"],
    runsIn: string | null = null,
  ) => [...drawn(apps, runsIn).matchAll(/<option[^>]*>([^<]*)</g)].map((match) => match[1]);

  it("mark an app that cannot hold a task there, and leave a ready one alone", () => {
    expect(
      labels([
        { runtime: "docker", state: "stopped" },
        { runtime: "podman", state: "missing" },
        { runtime: "container", state: "ready" },
        { runtime: "tart-linux", state: "ready" },
        { runtime: "tart-macos", state: "unsupported" },
        { runtime: "wsl", state: "unsupported" },
        { runtime: "hyperv", state: "unsupported" },
        { runtime: "lima", state: "needs-kvm" },
      ]),
    ).toEqual([
      "Working copy",
      "Docker\u2003not running",
      "Podman\u2003not installed",
      "Apple container",
      "Tart (Linux)",
      "Tart (macOS)\u2003needs a Mac with Apple silicon",
      "Lima\u2003needs KVM",
    ]);
  });

  it("offer WSL and Hyper-V on a Windows PC, and say which Windows keeps from the person's account", () => {
    const shown = labels([
      { runtime: "docker", state: "unsupported" },
      { runtime: "podman", state: "unsupported" },
      { runtime: "container", state: "unsupported" },
      { runtime: "wsl", state: "ready" },
      { runtime: "hyperv", state: "needs-access" },
    ]);
    expect(shown).toContain("WSL");
    expect(shown).toContain("Hyper-V\u2003not allowed for your account");
  });

  it("keep a chosen WSL on a computer that is no Windows PC, and say what it needs", () => {
    const shown = labels(
      [
        { runtime: "wsl", state: "unsupported" },
        { runtime: "hyperv", state: "unsupported" },
      ],
      "wsl",
    );
    expect(shown.at(-1)).toBe("WSL\u2003only on Windows");
  });

  // INF-24121's approved plan: Runs in "keeps only places on a computer", so this whole list is what it offers.
  it("carry no mark while the computer has not said", () => {
    expect(labels(null)).toEqual([
      "Working copy",
      "Docker",
      "Podman",
      "Apple container",
      "Tart (Linux)",
      "Tart (macOS)",
      "Lima",
      "WSL",
      "Hyper-V",
    ]);
  });

  // The same plan: "older windows, phones and computers go on reading it safely", here a first mate
  // that still sends the place in Runs in.
  it("show a cloud sandbox an older first mate sends, and let nobody choose it there", () => {
    expect(drawn(null, "cloud")).toMatch(/<option[^>]*disabled=""[^>]*>Cloud sandbox</);
  });
});

// INF-25099's goal: "Say plainly in Settings when the computer does not allow KVM or lacks the tool,
// and what the person can do", "showing the exact step".
describe("what Lima still needs, under Runs in", () => {
  const drawn = (fact: Parameters<typeof RunsInNeeds>[0]["fact"], there: string | null = "box") =>
    renderToStaticMarkup(<RunsInNeeds fact={fact} there={there} here={(text) => text} />);

  it("is said with the computer's name and the exact command, apart from the sentence", () => {
    const text = drawn({ runtime: "lima", state: "needs-access", command: "sudo the-step" });
    expect(text).toMatch(/box[^<]*<\/div>/);
    expect(text.match(/sudo the-step/g)).toHaveLength(1);
    expect(drawn({ runtime: "lima", state: "needs-kvm" })).toMatch(/KVM/);
  });

  it("is nothing for a ready one or another app", () => {
    expect(drawn({ runtime: "lima", state: "ready" })).toBe("");
    expect(drawn({ runtime: "docker", state: "missing" })).toBe("");
  });
});

describe("the computer Runs in marks", () => {
  it("is the first mate's or the one named, and none for Automatic, out of reach or removed", () => {
    expect(markedComputer(project(null), null)).toBeNull();
    expect(markedComputer(project("mini"), [mini])).toBe("mini");
    expect(markedComputer(project(AUTOMATIC_COMPUTER), [mini])).toBeUndefined();
    expect(markedComputer(project("mini"), [{ ...mini, reach: "out-of-reach" }])).toBeUndefined();
    expect(markedComputer(project("mini"), [])).toBeUndefined();
  });
});
