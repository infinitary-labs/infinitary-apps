import { describe, expect, it } from "vitest";
import { setup, WRITER } from "../../../../../tests/helpers/gitlabCommentWake";

// The task's intent (the captain's "i get the feeling that gh is fully
// integrated but that glab is not", filed as: wake the crewmate on new merge
// request comments, reply to and resolve a discussion): the wake path through
// the real GitLab forge, watcher and gateway against one GitLab stand-in whose
// merge request time stands still.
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
  // read bound is read again in narrower pages, a resolve answered with the
  // whole discussion is a receipt, and one oversized note's words come cut.
  it("reads on past a discussion page over the read bound, reads a huge note's words cut, and takes a resolve of it as accepted", async () => {
    const h = setup();
    const huge = (id: number, discussion: string) => ({
      id: discussion,
      notes: [
        {
          id,
          body: `${"w".repeat(1_500_000)}`,
          author: { id: WRITER, username: "maintainer" },
        },
      ],
    });
    h.discussions.push(huge(801, "big1"), huge(802, "big2"), huge(803, "big3"), {
      id: "small",
      notes: [{ id: 804, body: "short", author: { id: WRITER, username: "maintainer" } }],
    });
    await h.delivery().comments.readTask("invite");
    expect(h.wakes("invite").map((wake) => wake.comments.map((c) => c.id))).toEqual([
      [801, 802, 803, 804],
    ]);
    const base = "/projects/group%2Fapp/merge_requests/4";
    const raw = (await h.read.run({ path: `${base}/notes/801`, fields: ["body"] })).text;
    const words = JSON.parse(raw);
    expect(words.body.body).toHaveLength(200_000);
    expect(words.note).toContain("cut at 200000");
    const resolved = JSON.parse(
      (await h.write.run({ method: "PUT", path: `${base}/discussions/big1?resolved=true` })).text,
    );
    expect(resolved).toMatchObject({
      status: 200,
      ok: true,
      body: { id: "big1", resolved: true, notes: [{ id: 801 }] },
    });
    expect(h.discussions[0]?.resolved).toBe(true);
  });
});
