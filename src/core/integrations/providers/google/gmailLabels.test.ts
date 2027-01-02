import { NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, describe, expect, it } from "vitest";
import { ONCE_CHOICES } from "../../../../../tests/helpers/googleMcpStandIn";
import { type GoogleWorld, googleWorld } from "../../../../../tests/helpers/googleWorld";

/**
 * Filing whole Gmail conversations and keeping labels in order (the approved
 * inbox-zero plan, part 3: "Gmail gains an action that files or brings back a
 * whole conversation in one request ... Two more actions make a label, and
 * rename or color one. A read lists your filters. All fit today's
 * permission."), on the stand-in Gmail (`tests/helpers/googleMcpStandIn.ts`),
 * which asks each time mail leaves the inbox, as Google was seen to.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const REASON = "To file the shoot's emails.";

async function signedIn(): Promise<GoogleWorld> {
  const world = await googleWorld(cleanup);
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  return world;
}

/** A conversation of three emails in the inbox: its id, and its emails' ids. */
function conversation(world: GoogleWorld): { thread: string; emails: string[] } {
  const from = "Lena Ortiz <lena@ortiz-studio.com>";
  const thread = world.google.deliver({ from, subject: "October shoot", text: "Roof, 6am?" });
  const later = ["Bring the long lens.", "Invoice attached."].map((text) =>
    world.google.deliver({ from, subject: "Re: October shoot", text, threadId: thread }),
  );
  return { thread, emails: [thread, ...later] };
}

const call = (world: GoogleWorld, action: string, input: unknown) =>
  world.integrations.forTask("task-1").call("Google", action, input, undefined, REASON);

async function answered(world: GoogleWorld, action: string, input: unknown) {
  const answer = await call(world, action, input);
  expect(answer.refused, answer.text).toBeUndefined();
  return JSON.parse(fencedSpans(answer.text)[0]?.words ?? "") as Record<string, unknown>;
}

/** Call an action Google stops to ask about, and answer its question: what the click then did. */
async function clicked(
  world: GoogleWorld,
  action: string,
  input: unknown,
  choice: "ALLOW_ONCE" | "DENY_ONCE",
) {
  const before = new Set(asksOf(world).map((ask) => ask.id));
  expect((await call(world, action, input)).text).toContain("Google asks the captain");
  const question = asksOf(world).find((ask) => !before.has(ask.id));
  expect(question).toMatchObject({
    confirm: {
      asker: "Gmail",
      options: ONCE_CHOICES.map(([value, label]) => ({ value, label })),
    },
  });
  return world.integrations.sendAsk("task-1", question?.id ?? "", "once", choice);
}

/** The Gmail tools `run` called, in order: Google counts each as one request. */
async function requests(world: GoogleWorld, run: () => Promise<unknown>): Promise<string[]> {
  const before = world.google.calls("gmail").length;
  await run();
  return world.google
    .calls("gmail")
    .slice(before)
    .map((entry) => entry.tool);
}

const labelsOf = (world: GoogleWorld, ids: readonly string[]) =>
  ids.map((id) => world.google.mail.get(id)?.labelIds);
const asksOf = (world: GoogleWorld) => world.tasks.get("task-1")?.delivery?.writeAsks ?? [];

describe("Gmail conversations, labels and filters", () => {
  it("files a conversation of three emails under a label made for it in one call and one click, and brings it back in another call", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    const made = await answered(world, "create_label", { name: "Filed by Infinitary" });
    expect(made).toMatchObject({ name: "Filed by Infinitary", id: expect.any(String) });
    const label = String(made.id);

    // By the id the label came with, nothing is looked up.
    // Google asks once for the whole conversation, and the click sends that step again.
    expect(
      await requests(world, async () => {
        const input = { thread, add: [label], remove: ["INBOX"] };
        const filed = await clicked(world, "label_thread", input, "ALLOW_ONCE");
        expect(filed.outcome).toEqual({ kind: "ran" });
        expect(JSON.parse(fencedSpans(filed.answer ?? "")[0]?.words ?? "")).toEqual({
          thread,
          added: [{ id: label }],
          removed: [{ id: "INBOX" }],
        });
      }),
    ).toEqual(["label_thread", "unlabel_thread", "unlabel_thread"]);
    expect(labelsOf(world, emails)).toEqual(
      emails.map(() => ["UNREAD", "CATEGORY_PERSONAL", label]),
    );

    // By its name one look-up finds it, and the answer names its id for the next call.
    let back: unknown;
    expect(
      await requests(world, async () => {
        back = await answered(world, "label_thread", {
          thread,
          add: ["inbox"],
          remove: ["filed by infinitary"],
        });
      }),
    ).toEqual(["list_labels", "label_thread", "unlabel_thread"]);
    expect(back).toEqual({
      thread,
      added: [{ id: "INBOX" }],
      removed: [{ id: label, name: "Filed by Infinitary" }],
    });
    expect(labelsOf(world, emails)).toEqual(
      emails.map(() => ["UNREAD", "CATEGORY_PERSONAL", "INBOX"]),
    );
  });

  it("archives a whole conversation with one request and Google's question each time, and brings it back with one and none", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    for (let time = 0; time < 2; time += 1) {
      expect(
        await requests(world, () =>
          clicked(world, "label_thread", { thread, remove: ["INBOX"] }, "ALLOW_ONCE"),
        ),
      ).toEqual(["unlabel_thread", "unlabel_thread"]);
      expect(labelsOf(world, emails).flat()).not.toContain("INBOX");
      expect(
        await requests(world, () => answered(world, "label_thread", { thread, add: ["INBOX"] })),
      ).toEqual(["label_thread"]);
      expect(labelsOf(world, emails).every((ids) => ids?.includes("INBOX"))).toBe(true);
    }
  });

  it("asks Google's question, with no lasting yes, before one message leaves the inbox too", async () => {
    const world = await signedIn();
    const { thread: id } = conversation(world);
    const filed = await clicked(world, "label_message", { id, remove: ["INBOX"] }, "ALLOW_ONCE");
    expect(filed.outcome).toEqual({ kind: "ran" });
    expect(labelsOf(world, [id]).flat()).not.toContain("INBOX");
    await answered(world, "label_message", { id, add: ["INBOX"] });
  });

  it("leaves the conversation in the inbox with its label when the captain says no, and says so", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    const input = { thread, add: ["Receipts"], remove: ["INBOX"] };
    const { outcome } = await clicked(world, "label_thread", input, "DENY_ONCE");
    expect(outcome.kind === "refused" && outcome.why).toContain(
      "Gmail added Receipts to the conversation, but did not confirm removing INBOX.",
    );
    expect(labelsOf(world, emails)).toEqual(
      emails.map(() => ["UNREAD", "CATEGORY_PERSONAL", "INBOX", "Label_3"]),
    );
  });

  it("makes no change when a label does not exist, and names the action that makes one", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    const before = labelsOf(world, emails);
    const answer = await call(world, "label_thread", {
      thread,
      add: ["Studio"],
      remove: ["INBOX"],
    });
    expect(answer.text).toContain("Gmail has no label Studio");
    expect(answer.text).toContain("create_label");
    expect(labelsOf(world, emails)).toEqual(before);
  });

  it("says the label is on when Gmail then fails to remove another", async () => {
    const world = await signedIn();
    const { thread } = conversation(world);
    world.google.knobs.afterTaking.push("answer", "drop");
    const answer = await call(world, "label_thread", {
      thread,
      add: ["Label_3"],
      remove: ["UNREAD"],
    });
    expect(answer.text).toContain("Gmail added Label_3 to the conversation");
    expect(answer.text).toContain("UNREAD");
  });

  it("goes on after Google's question between the two steps, adding the label once", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    await call(world, "label_thread", { thread, add: ["Receipts"], remove: ["INBOX"] });
    const [question] = asksOf(world);
    expect(question).toMatchObject({ confirm: { asker: "Gmail", tool: "unlabel_thread" } });
    const tools = await requests(world, async () => {
      // The answers kept until the click are gone after a restart; the label still goes on once.
      await world.restart();
      const sent = await world.integrations.sendAsk(
        "task-1",
        question?.id ?? "",
        "once",
        "ALLOW_ONCE",
      );
      expect(sent.outcome).toEqual({ kind: "ran" });
    });
    expect(tools).not.toContain("label_thread");
    expect(labelsOf(world, emails)).toEqual(
      emails.map(() => ["UNREAD", "CATEGORY_PERSONAL", "Label_3"]),
    );
  });

  it("makes a label with a color, and renames and colors one found by its name", async () => {
    const world = await signedIn();
    expect(await answered(world, "create_label", { name: "Studio/2026", color: "teal" })).toEqual({
      id: expect.any(String),
      name: "Studio/2026",
      color: "teal",
    });
    expect(
      await answered(world, "update_label", {
        label: "receipts",
        name: "Invoices",
        color: "dark_green",
      }),
    ).toEqual({ id: "Label_3", name: "Invoices", color: "dark_green" });
    expect(world.google.labels.find((label) => label.id === "Label_3")?.name).toBe("Invoices");
    expect((await call(world, "update_label", { label: "Invoices" })).refused).toBe("invalid");
  });

  it("lists the filters by page, naming the labels each adds and removes, on a sign-in with no settings permission", async () => {
    const world = await signedIn();
    world.google.filters.push(
      {
        id: "f-1",
        criteria: { from: "billing@example.com" },
        action: { addLabelIds: ["Label_3"], removeLabelIds: ["INBOX"] },
      },
      { id: "f-2", criteria: { query: "list:weekly" }, action: { removeLabelIds: ["UNREAD"] } },
    );
    const first = await answered(world, "list_filters", { max: 1 });
    expect(first).toEqual({
      filters: [
        {
          id: "f-1",
          criteria: { from: "billing@example.com" },
          add: ["Receipts"],
          remove: ["INBOX"],
        },
      ],
      next_page: expect.any(String),
    });
    expect(await answered(world, "list_filters", { page: first.next_page })).toEqual({
      filters: [{ id: "f-2", criteria: { query: "list:weekly" }, add: [], remove: ["UNREAD"] }],
    });
  });

  it("keeps label_message's rules: an unsafe data reader's card first, the captain's Asks you, and Google's own question", async () => {
    const world = await signedIn();
    const { thread, emails } = conversation(world);
    const before = labelsOf(world, emails);
    const inputs = {
      label_thread: { thread, remove: ["INBOX"] },
      create_label: { name: "Studio" },
      update_label: { label: "Label_3", name: "Invoices" },
      list_filters: {},
    };
    world.readers.add("task-1");
    for (const [action, input] of Object.entries(inputs))
      await world.integrations.forReader("task-1").call("Google", action, input, undefined, REASON);
    expect(
      asksOf(world)
        .map((ask) => ask.kind === "integration" && ask.action)
        .sort(),
    ).toEqual(Object.keys(inputs).sort());
    world.readers.delete("task-1");

    const row = world.integrations.view().integrations[0];
    for (const action of Object.keys(inputs))
      world.integrations.setRule("google", action, false, row?.runsRevision);
    const held = world.google.calls("gmail").length;
    for (const [action, input] of Object.entries(inputs))
      expect((await call(world, action, input)).text).toContain("approval card");
    expect(world.google.calls("gmail")).toHaveLength(held);

    for (const action of Object.keys(inputs)) {
      const revision = world.integrations.view().integrations[0]?.runsRevision;
      world.integrations.setRule("google", action, true, revision);
      world.google.knobs.confirm.add(action);
    }
    for (const [action, input] of Object.entries(inputs))
      expect((await call(world, action, input)).text).toContain("Google asks the captain");
    expect(labelsOf(world, emails)).toEqual(before);
    expect(world.google.labels.map((label) => label.name)).not.toContain("Studio");
  });
});
