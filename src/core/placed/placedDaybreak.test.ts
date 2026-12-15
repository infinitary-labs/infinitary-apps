import { join } from "node:path";
import type { DaybreakHold, DaybreakRequestFailure, DaybreakRetry } from "@shared/daybreak";
import { readDaybreakBlocked } from "@shared/daybreakWords";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { ErrorWithDetails, errorFromResult, errorResult } from "@shared/remoteError";
import { type PlacedRosterTask, workOrders } from "@shared/work";
import { afterEach, describe, expect, it } from "vitest";
import { computerSelectors } from "../../../tests/helpers/accountSelectors";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeBinding } from "../../../tests/helpers/fakeSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { WorkDeviceContact } from "../connection/connection";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { ModelSession } from "../session/session";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PlacedSessions } from "./placedSessions";
import { WorkDevices } from "./workDevices";

const THERE = "work-computer";
const TASK = "task-daybreak";
const failure: DaybreakRequestFailure = {
  requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
  accountId: "acct-codex",
  model: { provider: "openai-codex", id: "gpt-6.1-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};
const hold: DaybreakHold = {
  failure,
  sessionId: "fake-session",
  heldAt: 1797020350697,
  deviceId: "not-the-connected-computer",
};
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});
function row(): PlacedRosterTask {
  return {
    task: TASK,
    open: false,
    closed: false,
    seq: 0,
    accountId: failure.accountId,
    daybreakHold: hold,
  };
}
function world(mode?: "present" | "missing" | "invalid" | "unavailable", capable = true) {
  const paths = appPathsFor(scratchDir("daybreak-home-admission-"));
  const db = freshDatabase();
  const now = () => 1797030000000;
  const tasks = new TaskService({ db, now });
  const inbox = new InboxStore(db, { now });
  seedTask(tasks, { id: TASK, title: "Check the work", status: "idle", deviceId: THERE });
  const devices = new WorkDevices();
  let contact: (value: WorkDeviceContact) => void = () => {};
  let rows: PlacedRosterTask[] = [];
  const asked: string[] = [];
  let answerOpen: ((args: unknown) => unknown) | undefined;
  const logs: string[] = [];
  const sessions: ModelSession[] = [];
  const detach = devices.attach({
    ask: async (_device, channel, args) => {
      asked.push(channel);
      if (channel === "inf:session:roster")
        return { tasksDir: join(paths.userData, "there"), tasks: rows };
      if (channel === "inf:session:open" && answerOpen) return answerOpen(args);
      if (channel !== "inf:session:open" || !mode) throw new Error(`Unexpected ${channel}`);
      rows = mode === "unavailable" ? [] : [row()];
      const metadata =
        mode === "present" ? hold : mode === "invalid" ? { sessionId: 42 } : undefined;
      throw errorFromResult(
        errorResult(
          new ErrorWithDetails("Worker refused this request.", {
            kind: "daybreak",
            failure,
            ...(metadata === undefined ? {} : { hold: metadata }),
          }),
        ),
      );
    },
    onWorkDevice: (listener) => {
      contact = listener;
      return () => {};
    },
    onViewDevice: () => () => {},
    onWorkVersion: (listener) => {
      listener(THERE, {
        contract: PROTOCOL_VERSION,
        takesWork: true,
        changes: capable ? ["daybreak-blue"] : [],
      });
      return () => {};
    },
  });
  const selectors = computerSelectors(() => null);
  const placed = new PlacedSessions({
    selectors: () => selectors,
    tasks,
    inbox,
    paths,
    devices,
    profiles: { pi: PI_CONTROL_PROFILE },
    deviceName: () => "Work computer",
    projectName: () => undefined,
    broadcastEvent: () => {},
    now,
    log: (line) => logs.push(line),
  });
  stops.push(async () => {
    for (const session of sessions) session.dispose();
    await Promise.all(sessions.map((session) => session.closed()));
    await placed.settled();
    await placed.stopCopies();
    detach();
    db.close();
  });
  const factory = placed.factories(THERE)?.pi;
  if (!factory) throw new Error("Missing placed Pi factory");
  const spec = crewmateSessionSpec(
    paths,
    {
      taskId: TASK,
      machineId: THERE,
      cwd: join(paths.userData, "there", TASK),
      model: failure.model,
    },
    fakeBinding(failure.accountId),
  );
  return {
    inbox,
    db,
    placed,
    asked,
    logs,
    list: (entries: PlacedRosterTask[]) => {
      rows = entries;
    },
    reach: async () => {
      contact({ deviceId: THERE, contact: "in-reach" });
      await placed.settled();
    },
    answerOpen: (answer: (args: unknown) => unknown) => {
      answerOpen = answer;
    },
    open: async (daybreakRetry?: DaybreakRetry) => {
      const session = await factory.open({ ...spec, ...(daybreakRetry ? { daybreakRetry } : {}) });
      sessions.push(session);
      return session;
    },
    saved: () => new InboxStore(db, { now }).daybreakHold(TASK),
  };
}

// The Daybreak admission contract keeps a worker stop before home delivery or factory fallback (docs/helper.md).
describe("durable home Daybreak admission", () => {
  it.each(["present", "missing", "invalid"] as const)(
    "keeps actual worker identity before a ModelSession exists with %s refusal metadata",
    async (mode) => {
      const h = world(mode);
      await h.reach();
      const caught = await h.open().catch((error: unknown) => error);
      expect(readDaybreakBlocked(caught)?.failure).toEqual(failure);
      expect(h.saved()).toMatchObject({ failure, sessionId: hold.sessionId, deviceId: THERE });
      const asks = [...h.asked];
      await expect(h.open()).rejects.toMatchObject({ failure });
      expect(h.asked).toEqual(asks);
      expect(h.asked.filter((channel) => channel === "inf:session:open")).toHaveLength(1);
    },
  );

  it("preserves a typed refusal without inventing an identity when neither source has a marker", async () => {
    const h = world("unavailable");
    await h.reach();
    const caught = await h.open().catch((error: unknown) => error);
    expect(readDaybreakBlocked(caught)?.failure).toEqual(failure);
    expect(h.saved()?.sessionId).toBeUndefined();
    expect(h.asked.filter((channel) => channel === "inf:session:open")).toHaveLength(1);
  });

  it("keeps a roster hold through another contact and an absent later marker", async () => {
    const h = world();
    h.list([row()]);
    await h.reach();
    expect(h.saved()).toMatchObject({ failure, sessionId: hold.sessionId, deviceId: THERE });
    h.list([]);
    await h.reach();
    expect(h.saved()).toMatchObject({ failure, sessionId: hold.sessionId, deviceId: THERE });
  });

  it("keeps a hold read by confirmation without waiting for another contact", async () => {
    const h = world();
    await h.reach();
    h.list([row()]);
    await h.placed.confirm(TASK);
    expect(h.saved()).toMatchObject({ failure, sessionId: hold.sessionId, deviceId: THERE });
  });

  it("does not publish the roster when the durable hold write fails", async () => {
    const h = world();
    h.db.exec(`CREATE TRIGGER reject_daybreak_home_hold BEFORE INSERT ON inbox_daybreak_holds
      BEGIN SELECT RAISE(ABORT, 'injected hold write failure'); END`);
    h.list([row()]);
    await h.reach();
    expect(h.logs.some((line) => line.includes("injected hold write failure"))).toBe(true);
    expect(h.saved()).toBeUndefined();
    expect(h.placed.accountOf(THERE, TASK)).toBeUndefined();
    expect(h.asked).toEqual(["inf:session:roster"]);
  });
});

// The accepted remote recovery rule allows attachment, not automatic release of the home's lane.
describe("home-owned explicit Daybreak recovery", () => {
  const token = { requestId: failure.requestId, sessionId: hold.sessionId };
  const recovered = {
    state: {
      sessionId: "recovered-session",
      backend: "pi",
      controlProfile: PI_CONTROL_PROFILE,
      streaming: false,
      accountId: failure.accountId,
      model: failure.model,
      daybreakRecovered: hold,
    },
  };

  it("sends the exact retry while retaining the home hold and ignores an older roster afterward", async () => {
    const h = world();
    h.list([row()]);
    await h.reach();
    let sent: unknown;
    h.answerOpen((args) => {
      sent = workOrders["inf:session:open"].request.parse(args);
      return recovered;
    });
    const session = await h.open(token);
    expect(sent).toMatchObject([
      {
        task: TASK,
        spec: {
          daybreakRetry: token,
          binding: { accountId: failure.accountId },
          model: failure.model,
        },
      },
    ]);
    expect(session.isStreaming()).toBe(false);
    expect(h.saved()).toMatchObject({ failure, deviceId: THERE });
    expect(h.asked).not.toContain("inf:session:prompt");
    expect(h.inbox.releaseDaybreak(TASK, failure.requestId)).toBe(true);
    await h.placed.confirm(TASK);
    expect(h.saved()).toBeUndefined();
    expect(h.asked.filter((channel) => channel === "inf:session:open")).toHaveLength(1);
  });

  it.each(["request", "session", "worker-confirmation", "capability"] as const)(
    "keeps the home held for missing %s",
    async (kind) => {
      const h = world(undefined, kind !== "capability");
      h.list([row()]);
      await h.reach();
      h.answerOpen(() => ({ state: { ...recovered.state, daybreakRecovered: undefined } }));
      const retry = { ...token };
      if (kind === "request") retry.requestId = "another-request";
      if (kind === "session") retry.sessionId = "another-session";
      await expect(h.open(retry)).rejects.toThrow();
      expect(h.saved()).toMatchObject({ failure, deviceId: THERE });
      expect(h.asked.filter((channel) => channel === "inf:session:open")).toHaveLength(
        kind === "worker-confirmation" ? 1 : 0,
      );
    },
  );
});
