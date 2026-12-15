import { describe, expect, it } from "vitest";
import { DATABASE_VERSION, openDatabase } from "../src/core/storage/db";
import { InboxStore } from "../src/core/storage/inboxStore";
import type { DaybreakRequestFailure } from "../src/shared/daybreak";
import { DaybreakBlocked } from "../src/shared/daybreakWords";
import { freshDatabase } from "./helpers/database";
import { tmpUserData } from "./helpers/migrations";

// A real-Pi direct Responses fixture's mismatched completion, without its credential.
const failure: DaybreakRequestFailure = {
  requestId: "a41ea26d-c1c8-4b9e-bc58-74c36b0cd266",
  accountId: "acct_ef941084bbf45f1d",
  model: { provider: "fm-custom-e95aeb8d778657ea", id: "operator-model" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};
const detail = { failure, sessionId: "session-work", deviceId: "worker-work" };

// The accepted failure rule requires explicit recovery, including turns with no inbox rows.
describe("durable Daybreak lane stops", () => {
  it("migrates an existing inbox and keeps a zero-row stop across reopening", () => {
    const home = tmpUserData();
    const before = openDatabase(home, DATABASE_VERSION - 1);
    const existing = new InboxStore(before).enqueue("firstmate", "Review the local change.");
    before.close();
    let db = openDatabase(home);
    let inbox = new InboxStore(db, { now: () => 100 });
    try {
      expect(inbox.pending("firstmate").map((row) => row.id)).toEqual([existing]);
      inbox.holdDaybreak("task-work", detail);
      expect(inbox.allFor("task-work")).toEqual([]);
      db.close();
      db = openDatabase(home);
      inbox = new InboxStore(db, { now: () => 200 });
      const wake = inbox.enqueue("task-work", "The requested check finished.");
      expect(inbox.daybreakHold("task-work")).toEqual({ ...detail, heldAt: 100 });
      expect(inbox.pending("task-work")).toEqual([]);
      expect(inbox.deliverable("task-work", 5)).toEqual([]);
      expect(inbox.deliverable("task-work", 5, 0)).toEqual([]);
      expect(inbox.pending("firstmate").map((row) => row.id)).toEqual([existing]);
      expect(inbox.allFor("task-work").map((row) => row.id)).toEqual([wake]);
    } finally {
      db.close();
    }
  });

  it.each(["firstmate", "task-work"])(
    "keeps %s stopped through generic recovery, acknowledgement and withdrawal",
    (recipient) => {
      const db = freshDatabase();
      const inbox = new InboxStore(db);
      try {
        const original = inbox.enqueue(recipient, "Review the local change.");
        inbox.markDelivered([original]);
        const held = inbox.holdDaybreak(recipient, detail);
        inbox.resetInFlight([], { unexpected: true });
        inbox.unstick(recipient);
        inbox.endOutage(recipient);
        inbox.movedProvider(recipient);
        inbox.movedProvider(recipient, { keepCrashHold: true });
        inbox.ack([original]);
        const later = inbox.enqueue(recipient, "The check finished.");
        inbox.withdraw([later]);
        expect(inbox.allFor(recipient)).toEqual([]);
        expect(inbox.daybreakHold(recipient)).toEqual(held);
        expect(() => inbox.assertDaybreakOpen(recipient)).toThrow(DaybreakBlocked);
        inbox.enqueue(recipient, "Carry on from the saved result.");
        expect(inbox.pending(recipient)).toEqual([]);
      } finally {
        db.close();
      }
    },
  );

  it("rolls back both hold and input settlement if the inbox write fails", () => {
    const db = freshDatabase();
    const inbox = new InboxStore(db);
    try {
      const id = inbox.enqueue("task-work", "Review the local change.");
      inbox.markDelivered([id]);
      db.exec(`CREATE TEMP TRIGGER reject_daybreak_settlement
        BEFORE UPDATE OF delivered_at ON inbox
        WHEN OLD.recipient = 'task-work' AND NEW.delivered_at IS NULL
        BEGIN SELECT RAISE(ABORT, 'injected inbox write failure'); END;`);
      expect(() => inbox.holdDaybreak("task-work", detail)).toThrow("injected inbox write failure");
      expect(inbox.daybreakHold("task-work")).toBeUndefined();
      expect(inbox.inFlight("task-work")).toEqual([expect.objectContaining({ id, attempts: 1 })]);
    } finally {
      db.close();
    }
  });

  it("returns in-flight input once without spending its attempt or scheduling recovery", () => {
    const db = freshDatabase();
    const inbox = new InboxStore(db);
    try {
      const held = inbox.enqueue("task-work", "Review the local change.");
      const other = inbox.enqueue("task-other", "Review another change.");
      inbox.markDelivered([held]);
      inbox.release([held]);
      inbox.markDelivered([held, other]);
      inbox.holdDaybreak("task-work", detail);
      inbox.holdDaybreak("task-work", detail);
      expect(inbox.allFor("task-work")[0]).toMatchObject({
        attempts: 1,
        deliveredAt: null,
        nextAttemptAt: null,
        failures: 0,
      });
      expect(inbox.inFlight("task-other")[0]).toMatchObject({ id: other, attempts: 1 });
      expect(inbox.inFlight("task-other")[0]?.deliveredAt).not.toBeNull();
      expect(inbox.pending("task-work")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("rejects stale row claims and reassignment without moving unrelated rows", () => {
    const db = freshDatabase();
    const inbox = new InboxStore(db);
    try {
      const held = inbox.enqueue("task-work", "Review the local change.");
      const other = inbox.enqueue("task-other", "Review another change.");
      const selected = inbox.pending("task-work").map((row) => row.id);
      inbox.holdDaybreak("task-work", detail);
      expect(() => inbox.markDelivered(selected)).toThrow(DaybreakBlocked);
      expect(() => inbox.reassign([other, held], "task-replacement")).toThrow(DaybreakBlocked);
      expect(inbox.allFor("task-work")[0]?.deliveredAt).toBeNull();
      expect(inbox.allFor("task-replacement")).toEqual([]);
      expect(inbox.pending("task-other").map((row) => row.id)).toEqual([other]);
      expect(() => inbox.markDelivered([other])).not.toThrow();
      expect(inbox.allFor("task-other")[0]?.deliveredAt).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("requires the current failure identity and never treats a repeated release as a new recovery", () => {
    const db = freshDatabase();
    const inbox = new InboxStore(db);
    const later = {
      ...detail,
      failure: { ...failure, requestId: "aadc1b0e-5a63-485b-9a9e-8d64285dade5" },
    };
    try {
      const first = inbox.holdDaybreak("task-work", detail);
      expect(inbox.holdDaybreak("task-work", later)).toEqual(first);
      expect(inbox.releaseDaybreak("task-work", later.failure.requestId)).toBe(false);
      expect(inbox.releaseDaybreak("task-other", failure.requestId)).toBe(false);
      expect(inbox.daybreakHold("task-work")).toEqual(first);
      const wake = inbox.enqueue("task-work", "The requested check finished.");
      expect(inbox.releaseDaybreak("task-work", failure.requestId)).toBe(true);
      expect(inbox.releaseDaybreak("task-work", failure.requestId)).toBe(false);
      expect(inbox.pending("task-work").map((row) => row.id)).toEqual([wake]);
      inbox.holdDaybreak("task-work", later);
      expect(inbox.releaseDaybreak("task-work", failure.requestId)).toBe(false);
      expect(inbox.daybreakHold("task-work")?.failure.requestId).toBe(later.failure.requestId);
      expect(inbox.pending("task-work")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
