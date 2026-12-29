import { describe, expect, it } from "vitest";
import { setup, WRITER } from "../../../../../tests/helpers/gitlabCommentWake";
import { seedTask } from "../../../tasks/seedTask";

// Intent: issue #2170, waking the crewmate on new merge request comments and
// replying to and resolving a discussion: the wake path through the real
// GitLab forge, watcher and gateway against one GitLab stand-in whose merge
// request time stands still.
describe("comments on a GitLab merge request", () => {
  it("wakes with the note's discussion, reads it, replies and resolves through the gateway, and wakes on the reviewer's next note but never on its own reply", async () => {
    const h = setup();
    const position = {
      new_path: "src/invite.ts",
      old_path: "src/invite.ts",
      new_line: 42,
      old_line: null,
    };
    h.discussions.push({
      id: "9f3a",
      notes: [
        {
          id: 501,
          body: "This drops the caption.",
          author: { id: WRITER, username: "maintainer" },
          position,
        },
      ],
    });
    await h.delivery().comments.readTask("invite");
    const [first] = h.wakes("invite");
    expect(first?.comments).toEqual([
      {
        id: 501,
        kind: "line",
        author: "maintainer",
        relation: "can-write",
        path: "src/invite.ts",
        line: 42,
        discussion: "9f3a",
      },
    ]);
    // The crewmate reads the note the wake named, replies in its discussion and resolves it.
    const named = first?.comments[0];
    const base = "/projects/group%2Fapp/merge_requests/4";
    const note = JSON.parse((await h.read.run({ path: `${base}/notes/${named?.id}` })).text);
    expect(note.body.body).toBe("This drops the caption.");
    const sent = JSON.parse(
      (
        await h.write.run({
          method: "POST",
          path: `${base}/discussions/${named?.discussion}/notes`,
          body: '{"body":"Fixed."}',
        })
      ).text,
    );
    expect(sent).toMatchObject({ status: 201, ok: true });
    const resolved = JSON.parse(
      (
        await h.write.run({
          method: "PUT",
          path: `${base}/discussions/${named?.discussion}?resolved=true`,
        })
      ).text,
    );
    expect(resolved).toMatchObject({ status: 200, ok: true });
    expect(h.discussions[0]?.resolved).toBe(true);
    // The gateway kept the reply's id: the next poll reads it and wakes nobody.
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite")).toHaveLength(1);
    h.discussions[0]?.notes.push({
      id: 503,
      body: "Thanks, one more.",
      author: { id: WRITER, username: "maintainer" },
      position,
    });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[501], [503]]);
    expect(h.wakes("invite")[1]?.comments[0]).toMatchObject({ replyTo: 501, discussion: "9f3a" });
  });

  it("reads a discussion page whose words pass the raw tool's 256 KiB limit, and a note after it still wakes", async () => {
    const h = setup();
    h.discussions.push(
      {
        id: "long",
        notes: [
          { id: 701, body: "x".repeat(400 * 1024), author: { id: WRITER, username: "maintainer" } },
        ],
      },
      {
        id: "next",
        notes: [{ id: 702, body: "after", author: { id: WRITER, username: "maintainer" } }],
      },
    );
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([[701, 702]]);
  });

  // The captain chose bounded recovery for large discussions: a page over the
  // read bound is read again in narrower pages, one note's words come cut by
  // whole characters, and a resolve too large to read is a receipt. Notes are
  // 900,000 characters, under GitLab's one-million limit.
  it("wakes for notes on a page over the read bound, serves a huge note's words cut and a resolve as a receipt, and leaves other routes as they were", async () => {
    const h = setup();
    const maintainer = { id: WRITER, username: "maintainer" };
    // A lone-surrogate cut would land at an odd offset here.
    const hugeBody = `a${"😀".repeat(449_999)}`;
    const extraText = "e".repeat(150_000);
    const huge = (id: number) => ({
      id: `big${id}`,
      notes: [{ id, body: hugeBody, extra: extraText, author: maintainer }],
    });
    h.discussions.push(huge(801), huge(802), huge(803), huge(804), huge(805), {
      id: "small",
      notes: [{ id: 806, body: "short", author: maintainer }],
    });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([
      [801, 802, 803, 804, 805, 806],
    ]);
    // A later note arrives on a wide page after the huge ones, and still wakes.
    for (let index = 0; index < 20; index++)
      h.discussions.push({
        id: `filler${index}`,
        notes: [{ id: 1000 + index, body: "ok", author: maintainer }],
      });
    h.discussions.push({ id: "later", notes: [{ id: 807, body: "more", author: maintainer }] });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([
      [801, 802, 803, 804, 805, 806],
      [807, ...Array.from({ length: 20 }, (_, index) => 1000 + index)],
    ]);
    const base = "/projects/group%2Fapp/merge_requests/4";
    const readText = (await h.read.run({ path: `${base}/notes/801`, fields: ["body", "extra"] }))
      .text;
    expect(Buffer.byteLength(readText)).toBeLessThanOrEqual(256 * 1024);
    const words = JSON.parse(readText);
    expect(words.body.extra).toBe(extraText);
    expect(words.body.body.isWellFormed()).toBe(true);
    expect(hugeBody.startsWith(words.body.body)).toBe(true);
    expect(words.body.body.length).toBeGreaterThan(1000);
    expect(words.note).toContain("is cut at");
    // Another route's oversized answer is refused as it always was.
    expect(
      (await h.read.run({ path: `${base}/discussions/big801`, fields: ["id", "notes"] })).text,
    ).toMatch(/exceeds the 256 KiB read limit/);
    // A receipt keeps at most 100 note ids and fits the limit it exists for.
    const crowded = h.discussions.find((d) => d.id === "small");
    for (let index = 0; index < 150; index++)
      crowded?.notes.push({ id: 5000 + index, body: "r", author: maintainer });
    h.answers.resolvePadding = 1024 * 1024;
    const crowdedText = (
      await h.write.run({ method: "PUT", path: `${base}/discussions/small?resolved=true` })
    ).text;
    expect(Buffer.byteLength(crowdedText)).toBeLessThanOrEqual(256 * 1024);
    const crowdedReceipt = JSON.parse(crowdedText);
    expect(crowdedReceipt.body.notes).toHaveLength(100);
    expect(crowdedReceipt.body.noteIds).toEqual({ kept: 100, of: 151 });
    expect(crowdedReceipt.body.resolved).toBe(true);
    // Past the 25 MiB hold the body is gone: the status alone is kept, and no id.
    h.answers.resolvePadding = 26 * 1024 * 1024;
    const resolvedText = (
      await h.write.run({ method: "PUT", path: `${base}/discussions/big801?resolved=true` })
    ).text;
    expect(Buffer.byteLength(resolvedText)).toBeLessThanOrEqual(256 * 1024);
    const resolved = JSON.parse(resolvedText);
    expect(resolved).toMatchObject({
      status: 200,
      ok: true,
      body: { receipt: expect.any(String) },
    });
    expect(resolved.body.notes).toBeUndefined();
    expect(resolved.body.noteIds).toBeUndefined();
    expect(h.discussions[0]?.resolved).toBe(true);
  });

  // The bug this guards: a note within the read limit as GitLab sent it passed
  // the limit once the gateway rendered it, and was served whole past it.
  it("cuts a note whose answer fits the read limit as GitLab sent it but not as served", async () => {
    const h = setup();
    const maintainer = { id: WRITER, username: "maintainer" };
    // GitLab's answer is the note's JSON: this body makes it exactly the 256 KiB limit.
    const empty = Buffer.byteLength(JSON.stringify({ id: 901, body: "", author: maintainer }));
    const body = "x".repeat(256 * 1024 - empty);
    h.discussions.push({ id: "edge", notes: [{ id: 901, body, author: maintainer }] });
    const text = (
      await h.read.run({
        path: "/projects/group%2Fapp/merge_requests/4/notes/901",
        fields: ["body"],
      })
    ).text;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(256 * 1024);
    const words = JSON.parse(text);
    expect(body.startsWith(words.body.body)).toBe(true);
    expect(words.note).toContain("is cut at");
  });

  // The bug this guards: a resolve kept for the captain's click reached GitLab
  // when they sent it, but its answer too long to read came back as an unknown
  // outcome instead of the receipt a resolve sent at once gets.
  it("answers a resolve sent on the captain's click with the receipt a resolve sent at once gets", async () => {
    const h = setup();
    // A task that only answers keeps even its own project's writes for the captain.
    seedTask(h.tasks, {
      id: "ask",
      title: "ask",
      status: "idle",
      repoId: "project",
      repoDir: h.dir,
      worktreeDir: h.dir,
      branch: "inf/ask",
      shape: { kind: "research", deliverable: "answer" },
    });
    h.discussions.push({
      id: "small",
      notes: [{ id: 806, body: "short", author: { id: WRITER, username: "maintainer" } }],
    });
    h.answers.resolvePadding = 1024 * 1024;
    await h.gateway.write("ask", {
      method: "PUT",
      path: "/projects/group%2Fapp/merge_requests/4/discussions/small?resolved=true",
    });
    expect(h.discussions[0]?.resolved).toBeUndefined();
    const [ask] = h.tasks.get("ask")?.delivery?.writeAsks ?? [];
    const sent = await h.gateway.sendAsk("ask", ask?.id ?? "");
    expect(sent).toMatchObject({ ok: true, outcome: { kind: "answered", status: 200 } });
    expect(JSON.parse(sent.answer ?? "").body).toMatchObject({
      id: "small",
      resolved: true,
      noteIds: { kept: 1, of: 1 },
    });
    expect(h.discussions[0]?.resolved).toBe(true);
  });

  // The captain chose bounded recovery: a reading the host cannot carry to its
  // end still wakes for the notes it read, and then says it was incomplete.
  it("wakes for the notes of an unfinished reading and then reports it incomplete", async () => {
    const h = setup();
    const maintainer = { id: WRITER, username: "maintainer" };
    for (let index = 0; index < 1001; index++)
      h.discussions.push({
        id: `t${index}`,
        notes: [{ id: 2000 + index, body: "x", author: maintainer }],
      });
    await expect(h.delivery().comments.readTask("invite")).rejects.toThrow(/run past 50 pages/);
    const wakes = h.wakes("invite");
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.comments).toHaveLength(1000);
  });
});
