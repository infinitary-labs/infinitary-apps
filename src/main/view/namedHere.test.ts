import { openInMemoryDatabase } from "@core/storage/db";
import { seedTask } from "@core/tasks/seedTask";
import { TaskProtocol } from "@core/tasks/taskProtocol";
import { TaskService } from "@core/tasks/taskService";
import { TaskTimeline } from "@core/tasks/taskTimeline";
import type { Card, PastCard } from "@shared/cards";
import { HERE } from "@shared/deviceNames";
import type { FeedLine } from "@shared/feed";
import { inLanguage } from "@shared/i18n/current";
import { englishOf, said, wordedLine } from "@shared/i18n/said";
import { wordedActivity, wordedRunsOn } from "@shared/i18n/wordedActivity";
import type { CoreInvokeChannel } from "@shared/ipc";
import { UNMANAGED } from "@shared/managedPolicy";
import { placementReasonNote } from "@shared/placement";
import type { TaskDetail } from "@shared/tasks";
import type { TimelineReading } from "@shared/timeline";
import { describe, expect, it, vi } from "vitest";
import { heldTools } from "../../../tests/helpers/fakeSession";
import {
  CAPTAIN,
  ownCards,
  ownRecord,
  ownTimeline,
  ownWords,
  pastUpdateCard,
  RUNS_HERE,
} from "../../../tests/helpers/firstMatesOwnWords";
import { fakeClockEachTest, setup, tick } from "../../../tests/helpers/firstmateHarness";
import { CaptainPlaces } from "../../core/devices/captainPlaces";
import { namedHere } from "./namedHere";

vi.mock("../../core/utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The approved plan (INF-3674, piece 3): a line saved as a fact is worded
// where it is shown, but a line a computer that controls the first mate
// renamed this computer in keeps those words, since its fact would word
// this computer again.
describe("the first mate's own feed lines on a computer that controls it", () => {
  it("keep their fact unless naming the first mate's computer changed their words", () => {
    const said = { m: "settleMergingChange", a: { change: "PR #61" } };
    const lines: FeedLine[] = [
      { kind: "info", text: "Merging PR #61", said, saidHere: true, at: 1 },
      {
        kind: "info",
        text: "Merging on this computer",
        said: { m: "settleMerging" },
        saidHere: true,
        at: 2,
      },
    ];
    expect(namedHere("inf:feed:recent", lines, () => "Studio Mac")).toEqual([
      lines[0],
      { kind: "info", text: "Merging on Studio Mac", saidHere: true, at: 2 },
    ]);
  });
});

// INF-3676: a task's record, the cards the first mate's computer writes itself and a line that
// says here as a place name that computer on one that controls it; a crewmate's words, the
// captain's and the brief the first mate served stay as they are.
describe("the first mate's own record, cards and places on a computer that controls it", () => {
  const there = (channel: CoreInvokeChannel, answer: unknown) =>
    namedHere(channel, answer, () => "MacBook Pro");

  it("names its computer in a task's own lines, readings, problem and why its start could not begin", () => {
    const record = there("inf:tasks:detail", ownRecord()) as TaskDetail;
    expect(
      record.activityLog.map((row) => [
        row.text,
        row.change && row.text.slice(row.change.from, row.change.to),
      ]),
    ).toEqual([
      ["Opened pull request #612.", "pull request #612"],
      [ownWords("MacBook Pro").note, undefined],
      // The pull request it links moves with the words before it.
      ["MacBook Pro could not reach #612 where the project lives.", "#612"],
      [`Checked the soundings on ${HERE.this}.`, undefined],
      [CAPTAIN.text, undefined],
    ]);
    expect(record.problem).toBe("something it needed is missing on MacBook Pro");
    // INF-14767: the Could not start bar's reason, which the host wrote from the same failure as
    // its own Activity line, names the first mate's computer and keeps the work computer's name.
    expect(record.startNotice).toEqual({
      reason:
        "Mac Studio cannot get INF-10918's work: its starting ref refs/infinitary/kept/525d77ca is missing on MacBook Pro.",
    });

    // The readings the record's Activity draws in place of its lines: its own note names it,
    // while the brief it served, which quotes the captain, and a crewmate's line stay.
    const written = ownTimeline();
    const reading = (readings: readonly TimelineReading[] | undefined, kind: string) =>
      readings?.find((one) => one.entry.content.kind === kind);
    const note = reading(record.timeline, "note");
    expect([note?.entry.summary, note?.text]).toEqual([
      "No sign-in for harbour.example is saved on MacBook Pro.",
      "No sign-in for harbour.example is saved on MacBook Pro.",
    ]);
    for (const kept of ["brief", "progress"]) {
      expect(reading(written, kept)?.text).toContain(HERE.this);
      expect(reading(record.timeline, kept)).toEqual(reading(written, kept));
    }
    expect(record.timeline).toHaveLength(written.length);
  });

  // INF-17004: Details' Runs on and Computer choice of a task Automatic placed on the first mate's
  // computer name it as Activity's line of the same choice does, and keep Mac Studio's name.
  it("names its computer where Details says the task runs and why Automatic chose it", () => {
    const { runsOn } = there("inf:tasks:detail", ownRecord()) as TaskDetail;
    expect(runsOn).toEqual({
      label: "MacBook Pro",
      source: "project",
      reason: "Automatic chose MacBook Pro: it can run this project and had room to start.",
      reasonSaid: expect.objectContaining({ m: expect.any(String) }),
      candidates: [
        "MacBook Pro: chosen. After pending work: 6.0 CPUs and 12.0 GiB memory available.",
        "Mac Studio: compatible, with less room to start. After pending work: 2.0 CPUs and 4.0 GiB memory available.",
      ],
    });
    // INF-17786: the window words the named reason in its own language and keeps the name.
    const german = inLanguage("de", () => wordedRunsOn({ runsOn } as TaskDetail).runsOn);
    expect(german?.label).toBe("MacBook Pro");
    expect(german?.reason).toContain("MacBook Pro");
    expect(german?.reason).not.toBe(runsOn?.reason);
    expect(german?.reason).not.toMatch(/diese[mn]? Computer/i);
  });

  it("names its computer in the cards it wrote itself, with the change bar moved", () => {
    const cards = ownCards();
    const [update, pause, soundings] = there("inf:cards:list", cards) as Card[];
    expect(update?.body).toContain("MacBook Pro has alpha 0.7.1-alpha.557.");
    expect(update?.body).toContain("Update it sends MacBook Pro's Infinitary to it");
    expect(update?.body).not.toMatch(/this computer/i);
    const mark = update?.changes?.marks[0] ?? -1;
    expect(update?.body.slice(mark)).toMatch(/^<p>Update it sends MacBook Pro/);
    expect(pause?.title).toBe("Your first mate cannot run on MacBook Pro right now");
    expect(soundings).toEqual(cards[2]);
    expect(there("inf:cards:show", cards[0])).toEqual(update);
    expect((there("inf:cards:show-past", pastUpdateCard()) as PastCard).body).toBe(update?.body);
  });

  it("says on that computer where a line said here as a place", () => {
    const line: FeedLine = {
      kind: "info",
      text: englishOf(RUNS_HERE),
      said: RUNS_HERE,
      at: 3,
      saidHere: true,
    };
    const [named] = there("inf:feed:recent", [line]) as FeedLine[];
    const movedThere = "harbour-site runs on MacBook Pro now. Its next task starts on MacBook Pro.";
    expect(named).toMatchObject({ text: movedThere, saidHere: true });
    // Worded again in the window's language from its fact, it still names that computer.
    expect(named && wordedLine(named)).toBe(movedThere);
  });
});

// INF-15249: a card line's summary carries the fact a window words it from. Where naming the first
// mate's computer changed the summary, the fact would word this computer again, so the named
// English stands without it; a summary naming no computer keeps its fact.
describe("a card line the first mate's computer recorded, on a computer that controls it", () => {
  const offer = (title: string): TimelineReading => {
    const summarySaid = said("timelineCardOffer", { title });
    return {
      entry: {
        schemaVersion: 1,
        id: `offer:${title}`,
        taskId: "harbour",
        at: 1000,
        actor: { kind: "host" },
        summary: englishOf(summarySaid),
        content: {
          kind: "card-offer",
          version: 1,
          ref: {
            source: "card-observation",
            cardId: "pause",
            lifecycleId: "pause:1",
            observationId: `offer:${title}`,
            offerId: `offer:${title}`,
            interactionId: null,
            messageId: null,
          },
        },
        links: [],
        quiet: false,
        aliases: [],
      },
      summarySaid,
      actorLabel: "Recorded by the app",
      text: title,
    };
  };

  it("names that computer in its summary in place of the fact, and keeps a fact naming none", () => {
    const pause = offer(`Your first mate cannot run on ${HERE.this} right now`);
    const soundings = offer("Chart the soundings?");
    const record = namedHere(
      "inf:tasks:detail",
      { activityLog: [], timeline: [pause, soundings], problem: null },
      () => "MacBook Pro",
    ) as TaskDetail;
    expect(record.timeline?.[0]).not.toHaveProperty("summarySaid");
    expect(record.timeline?.[0]?.entry.summary).toBe(
      'Card "Your first mate cannot run on MacBook Pro right now"',
    );
    expect(record.timeline?.[1]).toEqual(soundings);
    // A French window draws the named line as named, and words the other.
    const french = inLanguage("fr", () => wordedActivity(record));
    expect(french.timeline?.map((reading) => [reading.entry.summary, reading.actorLabel])).toEqual([
      ['Card "Your first mate cannot run on MacBook Pro right now"', "Enregistré par l’app"],
      ["Carte «\u00a0Chart the soundings?\u00a0»", "Enregistré par l’app"],
    ]);
  });
});

// INF-16993: Automatic's line saying it chose the first mate's own computer saves that computer as
// a place. In a record's Activity on a computer that controls it, the line and the reading drawn
// in its place, its summary and its text, name that computer in the window's language, as their
// English named it before the line saved a fact.
describe("Automatic's choice of the first mate's computer, in a record on a computer that controls it", () => {
  it("names that computer in the window's language", () => {
    const db = openInMemoryDatabase();
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, { id: "harbour", title: "Chart the harbour", status: "queued" });
    const note = placementReasonNote({ computerId: null, computerName: HERE.This });
    tasks.note("harbour", note.text, { news: true, feed: true, data: note.data });
    const protocol = new TaskProtocol({
      tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      timeline: new TaskTimeline({ tasks }),
    });
    const record = namedHere(
      "inf:tasks:detail",
      protocol.detail("harbour"),
      () => "MacBook Pro",
    ) as TaskDetail;
    db.close();
    const shown = (language: string) => {
      const worded = inLanguage(language, () => wordedActivity(record));
      const line = worded.activityLog.find((row) => row.text.includes("MacBook Pro"));
      const reading = worded.timeline?.find((one) => one.entry.content.kind === "note");
      return [line?.text, reading?.entry.summary, reading?.text];
    };
    const english = "Automatic chose MacBook Pro: it can run this project and had room to start.";
    expect(shown("en")).toEqual([english, english, english]);
    const german =
      "Automatisch hat die Aufgabe MacBook Pro zugewiesen: Dort läuft dieses Projekt, und es gab Platz zum Starten.";
    expect(shown("de")).toEqual([german, german, german]);
  });
});

// The plan's reproduction: a Tailscale and a Connect card the first mate offered read "this computer" and "here" on
// another computer's window, which renames only the cards the host wrote itself, so the name goes in as they are made.
describe("the first mate's Settings-button cards in a window on another computer", () => {
  fakeClockEachTest();
  it.each([
    {
      home: "harbour-linux",
      written: "harbour-linux",
      title: "Turn on Tailscale on harbour-linux",
      joins: "Turning on Tailscale joins harbour-linux directly",
      link: "Make a link on harbour-linux, then paste it",
    },
    {
      home: "<i>$& this computer</i>",
      written: "&lt;i&gt;$&amp; this computer&lt;/i&gt;",
      title: "Turn on Tailscale on <i>$& this computer</i>",
      joins: "Turning on Tailscale joins &lt;i&gt;$&amp; this computer&lt;/i&gt; directly",
      link: "Make a link on &lt;i&gt;$&amp; this computer&lt;/i&gt;, then paste it",
    },
    {
      home: undefined,
      written: "this computer",
      title: "Turn on Tailscale on this computer",
      joins: "Turning on Tailscale joins this computer directly",
      link: "Make a link on this computer, then paste it",
    },
  ])("reads where to press, with the first mate's computer named $home", async (named) => {
    const places = new CaptainPlaces({
      devices: () => [],
      ...(named.home ? { homeName: () => named.home } : {}),
      now: () => Date.now(),
    });
    const { agent, session, specs, supervisor } = setup({ captainPlaces: places });
    agent.bindAppDispatch(async (channel) =>
      channel === "inf:policy:get" ? (UNMANAGED as never) : ([] as never),
    );
    await agent.converse("turn on Tailscale and connect another computer");
    const tool = heldTools(specs[0]).find((entry) => entry.name === "app_change");
    if (!tool) throw new Error("Missing app_change");
    for (const [action, value] of [
      ["device-tailscale", { enabled: true }],
      ["device-invite", { name: "This computer" }],
    ] as const)
      await tool.run({ action, value, evidence: "the captain asked" });

    const shown = namedHere(
      "inf:cards:list",
      supervisor.cards.snapshot(),
      () => named.home ?? "Studio Mac",
    ) as Card[];
    const [tailscale, connect] = ["app-device-tailscale", "app-device-invite"].map((id) =>
      shown.find((card) => card.id.includes(id)),
    );
    expect(tailscale?.title).toBe(named.title);
    expect(tailscale?.body).toContain(named.joins);
    expect(connect?.body).toContain(named.link);
    // A device's own name is its name, never read as the first mate's computer.
    expect(connect?.title).toBe("Connect your This computer");
    expect(connect?.body).toContain("into Infinitary on your This computer");
    expect(`${tailscale?.body}${connect?.body}`).not.toContain("<i>");
    for (const [how, words] of [
      ["phone", "Your first mate stays on"],
      ["another-user", "like every user on"],
    ] as const) {
      await tool.run({ action: "device-invite", value: { how }, evidence: "the captain asked" });
      const invite = (
        namedHere("inf:cards:list", supervisor.cards.snapshot(), () => "Studio Mac") as Card[]
      ).find((card) => card.id.includes("app-device-invite"));
      expect(invite?.body).toContain(`${words} ${named.written}`);
    }
    session.emitTurnEnd("Offered.");
    session.resolveNextPrompt();
    await tick();
  });

  // Across staggered updates, a viewer whose catalog lacks the reworded
  // facts shows the words saved beside them, which name the home and where the form opens.
  it("keeps the add-form cards' corrected words on a viewer without their facts", async () => {
    const places = new CaptainPlaces({
      devices: () => [],
      homeName: () => "Studio Mac",
      now: () => Date.now(),
    });
    const { agent, session, specs, supervisor } = setup({ captainPlaces: places });
    agent.bindAppDispatch(async (channel) =>
      channel === "inf:policy:get" ? (UNMANAGED as never) : ([] as never),
    );
    await agent.converse("add my mini");
    const tool = heldTools(specs[0]).find((entry) => entry.name === "app_change");
    if (!tool) throw new Error("Missing app_change");
    const saved: string[] = [];
    for (const value of [{ how: "address" }, { how: "link", can: "work" }]) {
      await tool.run({ action: "device-invite", value, evidence: "the captain asked" });
      const card = supervisor.cards.snapshot().find((one) => one.id.includes("app-device-invite"));
      saved.push(card?.body ?? "");
    }
    session.emitTurnEnd("Offered.");
    session.resolveNextPrompt();
    await tick();

    vi.resetModules();
    vi.doMock("@shared/i18n/messages.generated", async (original) => {
      const catalog = await original<typeof import("@shared/i18n/messages.generated")>();
      const MESSAGES: Record<string, unknown> = { ...catalog.MESSAGES };
      for (const added of [
        "devicesAddressFormSetUpOver",
        "devicesAddressFormOpenOnComputer",
        "devicesAddOnlyOpenOnComputer",
      ])
        delete MESSAGES[added];
      return { ...catalog, MESSAGES };
    });
    try {
      const older = await import("@shared/i18n/said");
      await (await import("@shared/i18n/load")).loadLanguage("fr");
      (await import("@shared/i18n/current")).setCurrentLanguage("fr");
      const [address, workOnly] = saved.map((body) => older.wordSaidMarks(body));
      expect(address).toContain(">I set it up from Studio Mac over SSH, with your own SSH key");
      expect(address).toContain(
        ">Open the form in Infinitary on a computer, then type its address or pick it from the computers on Studio Mac's network.<",
      );
      // The same viewer still words the facts it has, so the lines above are its fallback.
      expect(workOnly).toContain(">Votre second reste sur Studio Mac");
      expect(workOnly).toContain(
        ">Open the form in Infinitary on a computer, with only that switch on,",
      );
    } finally {
      vi.doUnmock("@shared/i18n/messages.generated");
      vi.resetModules();
    }
  });
});
