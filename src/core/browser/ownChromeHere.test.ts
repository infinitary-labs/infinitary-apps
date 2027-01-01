import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ASKS_FIRST_MAX, type OwnChromeView } from "@shared/ownChrome/setting";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostOwnChrome, HostOwnChromeGap, HostOwnChromeWay } from "../host";
import { OwnChromeHere } from "./ownChromeHere";
import type { TaskBrowsers } from "./taskBrowsers";

/**
 * The person's choice about their own Chrome on one computer
 * (docs/task-browser.md, "The person's own Chrome"): off until they turn it
 * on, one record that outlives the app, and a way to Chrome only while the
 * switch is on and no organization says no. The rules across every order of
 * steps are in `ownChromeHere.bounded.test.ts`.
 */

function here(file = join(scratchDir("infinitary-own-chrome-"), "own-chrome.json")) {
  const asked: string[] = [];
  let trusts: ((key: string) => boolean) | undefined;
  const world = {
    gap: "closed" as HostOwnChromeGap | undefined,
    cannot: undefined as ReturnType<HostOwnChromeWay["cannot"]>,
    organization: false,
    removes: true,
    fails: false,
    project: null as string | null,
  };
  const choice = new OwnChromeHere({
    file,
    own: {
      ready: () => world.gap === undefined,
      gap: async () => world.gap,
      version: () => "143.0.1",
      way: {
        cannot: () => world.cannot,
        start: async (by) => {
          asked.push("start");
          if (world.fails) throw new Error("no folder");
          trusts = by.trusts;
        },
        stop: async ({ remove }) => {
          asked.push(remove ? "stop and remove" : "stop");
          return world.removes;
        },
        showStore: async () => {
          asked.push("store");
        },
        openChrome: async () => {
          asked.push("open Chrome");
        },
      },
    } as HostOwnChrome,
    off: () => world.organization,
    project: () => world.project,
    title: (taskId) => taskId,
    browsers: () =>
      ({
        ownChromeHeard: () => undefined,
        ownChromeOff: () => asked.push("tasks let go"),
        ownChromeChanged: async () => undefined,
      }) as unknown as TaskBrowsers,
  });
  const extensionSays = (key: string) => {
    world.gap = undefined;
    return trusts?.(key);
  };
  return { asked, world, choice, file, extensionSays };
}

const viewOf = (changed: { ok: boolean; view?: OwnChromeView }) => {
  if (!changed.view) throw new Error(JSON.stringify(changed));
  return changed.view;
};

describe("the person's own Chrome on one computer", () => {
  it("is off until they turn it on, and no task uses it before its extension proved itself", async () => {
    const one = here();
    expect(await one.choice.view()).toMatchObject({ on: false, tabs: "group", useOn: null });
    await one.choice.open();
    expect(one.asked).toEqual([]);
    expect(viewOf(await one.choice.change({ kind: "on" })).link).toBe("waiting");
    expect(one.asked).toEqual(["start", "store"]);
    expect(one.choice.choice.uses("t1")).toBe(false);
    expect(one.extensionSays("first")).toBe(true);
    expect(one.extensionSays("another")).toBe(false);
    expect(one.choice.choice.uses("t1")).toBe(true);
    expect(await one.choice.view()).toMatchObject({ link: "connected", version: "143.0.1" });
  });

  it("keeps the choice across a restart, and starts the way again only where it was on", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.change({ kind: "tabs", tabs: "window" });
    one.choice.choice.stop("t1");
    const next = here(one.file);
    expect(next.choice.choice.uses("t1")).toBe(false);
    await next.choice.open();
    expect(next.asked).toEqual(["start"]);
    expect(next.choice.choice.uses("t1")).toBe(true);
    expect(next.choice.choice.ownWindow()).toBe(true);
    expect(next.choice.choice.stopped("t1")).toBe(true);
    await next.choice.change({ kind: "off" });
    const last = here(one.file);
    await last.choice.open();
    expect(last.asked).toEqual([]);
  });

  it("reads a record it cannot read as off", async () => {
    const one = here();
    writeFileSync(one.file, '{"version":1,"on":"yes"}');
    const next = here(one.file);
    await next.choice.open();
    expect(next.asked).toEqual([]);
    expect((await next.choice.view()).on).toBe(false);
  });

  it("turns off on disk before the tasks let go, and says when the extension stayed in a closed Chrome", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    one.asked.length = 0;
    one.world.removes = false;
    expect(viewOf(await one.choice.change({ kind: "off" }))).toMatchObject({
      on: false,
      left: true,
    });
    expect(one.asked).toEqual(["tasks let go", "stop and remove"]);
    expect(JSON.parse(readFileSync(one.file, "utf8"))).toMatchObject({ on: false });
  });

  it("uses it only for the projects ticked under Use on", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.change({ kind: "use-on", projects: ["web"] });
    expect(one.choice.choice.uses("t1")).toBe(false);
    one.world.project = "web";
    expect(one.choice.choice.uses("t1")).toBe(true);
    await one.choice.change({ kind: "use-on", projects: [] });
    expect(one.choice.choice.uses("t1")).toBe(false);
  });

  it("keeps the sites that ask first by name, and takes back a task's yes for one put on the list again", async () => {
    const one = here();
    const put = (site: string, ask = true) => one.choice.change({ kind: "ask-first", site, ask });
    expect(viewOf(await put("https://Harbor-Bank.example/login")).asksFirst).toEqual([
      "harbor-bank.example",
    ]);
    expect(await put("not a site")).toMatchObject({ ok: false });
    one.choice.choice.allow("t1", ["harbor-bank.example"]);
    await put("harbor-bank.example");
    expect(one.choice.choice.allowed("t1", "harbor-bank.example")).toBe(true);
    await put("harbor-bank.example", false);
    await put("harbor-bank.example");
    expect(one.choice.choice.allowed("t1", "harbor-bank.example")).toBe(false);
    for (let at = 1; at < ASKS_FIRST_MAX; at += 1) await put(`site${at}.example`);
    expect(await put("one-more.example")).toMatchObject({ ok: false });
  });

  it("never turns on against the organization, without Chrome, or before the extension is listed", async () => {
    const one = here();
    one.world.organization = true;
    expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    expect((await one.choice.view()).organization).toBe(true);
    one.world.organization = false;
    for (const cannot of ["no-chrome", "not-listed"] as const) {
      one.world.cannot = cannot;
      expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    }
    expect(one.asked).toEqual([]);
  });

  it("keeps the home organization's no while the home is out of reach", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.homeSaid(true);
    expect(one.choice.choice.uses("t1")).toBe(false);
    const next = here(one.file);
    await next.choice.open();
    expect(next.asked).toEqual([]);
    await next.choice.homeSaid(false);
    expect(next.asked).toEqual(["start"]);
    expect(next.choice.choice.uses("t1")).toBe(true);
  });

  it("stays off and says so when the way to Chrome cannot be made", async () => {
    const one = here();
    one.world.fails = true;
    expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    expect((await one.choice.view()).on).toBe(false);
  });
});
