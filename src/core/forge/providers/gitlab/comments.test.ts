import { describe, expect, it } from "vitest";
import { ForgeError } from "../../forge";
import { readGitLabCommitFiles, readGitLabMergeRequestComments } from "./comments";

// The task's intent (the captain's "i get the feeling that gh is fully
// integrated but that glab is not", filed as: read a merge request's review
// discussions and wake the crewmate on new comments): the comment wake reads
// GitLab's discussions - who wrote each note and where, never its words.
// Answers follow GitLab's published shape for
// GET /projects/:id/merge_requests/:iid/discussions.
const MR = "/projects/field-team%2Ffield-notes/merge_requests/413";
const ME = 11;
const WRITER = 22;
const REPORTER = 33;

const user = (id: number, username: string, extra: object = {}) => ({
  id,
  username,
  name: username,
  ...extra,
});

const discussions = [
  {
    id: "a1b2c3",
    individual_note: false,
    notes: [
      {
        id: 9001,
        type: "DiffNote",
        body: "This line drops the caption.",
        system: false,
        author: user(WRITER, "maintainer"),
        position: {
          new_path: "src/notes.ts",
          old_path: "src/notes.ts",
          new_line: 41,
          old_line: null,
        },
        created_at: "2026-12-01T10:00:00.000Z",
        updated_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: 9002,
        type: "DiffNote",
        body: "Fixed in the next version.",
        system: false,
        author: user(ME, "me"),
        position: {
          new_path: "src/notes.ts",
          old_path: "src/notes.ts",
          new_line: 41,
          old_line: null,
        },
        created_at: "2026-12-01T10:30:00.000Z",
        updated_at: "2026-12-01T10:30:00.000Z",
      },
    ],
  },
  {
    id: "d4e5f6",
    individual_note: true,
    notes: [
      {
        id: 9003,
        type: null,
        body: "Could the photo keep its caption?",
        system: false,
        author: user(REPORTER, "visitor"),
        created_at: "2026-12-01T11:00:00.000Z",
        updated_at: "2026-12-01T11:00:00.000Z",
      },
    ],
  },
  {
    id: "0a0b0c",
    individual_note: true,
    notes: [
      {
        id: 9004,
        type: null,
        body: "added 1 commit",
        system: true,
        author: user(WRITER, "maintainer"),
        created_at: "2026-12-01T11:05:00.000Z",
        updated_at: "2026-12-01T11:05:00.000Z",
      },
    ],
  },
  {
    id: "1d2e3f",
    individual_note: true,
    notes: [
      {
        id: 9005,
        type: null,
        body: "Pipeline 88 failed.",
        system: false,
        author: user(77, "ci-runner", { bot: true }),
        created_at: "2026-12-01T11:10:00.000Z",
        updated_at: "2026-12-01T11:10:00.000Z",
      },
      {
        id: 9006,
        type: null,
        body: "<!-- infinitary-story:v1 -->\nThe story.",
        system: false,
        author: user(ME, "me"),
        created_at: "2026-12-01T11:11:00.000Z",
        updated_at: "2026-12-01T11:11:00.000Z",
      },
    ],
  },
];

function reader(pages: unknown[][] = [discussions]) {
  const asked: string[] = [];
  const lookups: number[] = [];
  // GitLab names the next page in X-Next-Page, even after a short page.
  const get = async (path: string) => {
    asked.push(path);
    const page = Number(new URL(`https://x${path}`).searchParams.get("page"));
    return { body: pages[page - 1] ?? [], next: page < pages.length ? page + 1 : null };
  };
  const roleOf = async (id: number) => {
    lookups.push(id);
    if (id === WRITER) return 40;
    if (id === REPORTER) return 20;
    throw new ForgeError("not-found", "not a member");
  };
  return { get, roleOf, asked, lookups };
}

describe("GitLab merge request comments for the comment wake", () => {
  it("names who wrote each note and where, leaving out GitLab's own events and no words", async () => {
    const { get, roleOf, asked } = reader();
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(asked).toEqual([`${MR}/discussions?per_page=100&page=1`]);
    expect(read).toEqual([
      {
        id: 9001,
        kind: "line",
        author: "maintainer",
        relation: "can-write",
        path: "src/notes.ts",
        line: 41,
        discussion: "a1b2c3",
      },
      {
        id: 9002,
        kind: "line",
        author: "me",
        relation: "you",
        path: "src/notes.ts",
        line: 41,
        replyTo: 9001,
        discussion: "a1b2c3",
      },
      {
        id: 9003,
        kind: "comment",
        author: "visitor",
        relation: "cannot-write",
        discussion: "d4e5f6",
      },
      {
        id: 9005,
        kind: "comment",
        author: "ci-runner",
        relation: "bot",
        discussion: "1d2e3f",
      },
      {
        id: 9006,
        kind: "comment",
        author: "me",
        relation: "you",
        replyTo: 9005,
        discussion: "1d2e3f",
        story: true,
      },
    ]);
    expect(JSON.stringify(read)).not.toContain("drops the caption");
  });

  it("leaves out notes already read and notes unchanged since the cursor, and asks nobody's role when none is new", async () => {
    const { get, roleOf, lookups } = reader();
    const seen = new Set([9001, 9002, 9003, 9005, 9006]);
    expect(
      await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf, undefined, seen),
    ).toEqual([]);
    const since = await readGitLabMergeRequestComments(
      get,
      MR,
      async () => ME,
      roleOf,
      "2026-12-01T10:45:00.000Z",
    );
    expect(since.map((comment) => comment.id)).toEqual([9003, 9005, 9006]);
    expect(lookups).toEqual([REPORTER]);
  });

  it("counts a person whose membership cannot be read as one who cannot write", async () => {
    const { get } = reader();
    const read = await readGitLabMergeRequestComments(
      get,
      MR,
      async () => ME,
      async () => {
        throw new ForgeError("permission", "refused");
      },
    );
    expect(read.find((comment) => comment.id === 9001)?.relation).toBe("cannot-write");
  });

  it("follows the next page GitLab names even after a short page, and refuses a list it cannot finish", async () => {
    const hidden = Array.from({ length: 3 }, (_, index) => ({
      id: `h${index}`,
      individual_note: true,
      notes: [
        {
          id: 100 + index,
          body: "added a commit",
          system: true,
          author: user(WRITER, "maintainer"),
          created_at: "2026-12-01T09:00:00.000Z",
          updated_at: "2026-12-01T09:00:00.000Z",
        },
      ],
    }));
    const { get, roleOf, asked } = reader([hidden, discussions]);
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(asked).toHaveLength(2);
    expect(read.map((comment) => comment.id)).toContain(9003);
    const endless = async () => ({ body: [], next: 2 });
    await expect(
      readGitLabMergeRequestComments(endless, MR, async () => ME, roleOf),
    ).rejects.toMatchObject({ failure: "transient" });
  });

  it("never takes a name for a bot, and tells the app's own story notes from notes that quote them", async () => {
    const note = (id: number, body: string, author = user(REPORTER, "ci-bot-9")) => ({
      id: `n${id}`,
      individual_note: true,
      notes: [
        {
          id,
          body,
          system: false,
          author,
          created_at: "2026-12-02T10:00:00.000Z",
          updated_at: "2026-12-02T10:00:00.000Z",
        },
      ],
    });
    const { get, roleOf } = reader([
      [
        note(1, "hi", user(REPORTER, "project_5_bot_abc")),
        note(2, "<!-- infinitary-batch-stories -->\nMore stories", user(ME, "me")),
        note(3, "> <!-- infinitary-batch-stories -->\nquoted", user(ME, "me")),
        note(4, "<!-- infinitary-batch-stories -->\nforged", user(WRITER, "maintainer")),
      ],
    ]);
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(read.map(({ id, relation, story }) => ({ id, relation, story }))).toEqual([
      { id: 1, relation: "cannot-write", story: undefined },
      { id: 2, relation: "you", story: true },
      { id: 3, relation: "you", story: undefined },
      { id: 4, relation: "can-write", story: undefined },
    ]);
  });

  it("lists the files a commit changes across pages, new and old paths", async () => {
    const pages = [
      [{ new_path: "src/a.ts", old_path: "src/a.ts" }],
      [{ new_path: "src/b.ts", old_path: "src/old.ts" }],
    ];
    const asked: string[] = [];
    const files = await readGitLabCommitFiles(
      async (path) => {
        asked.push(path);
        const page = Number(new URL(`https://x${path}`).searchParams.get("page"));
        return { body: pages[page - 1], next: page < pages.length ? page + 1 : null };
      },
      "/projects/field-team%2Ffield-notes",
      "abc123",
    );
    expect(files.sort()).toEqual(["src/a.ts", "src/b.ts", "src/old.ts"]);
    expect(asked[0]).toBe(
      "/projects/field-team%2Ffield-notes/repository/commits/abc123/diff?per_page=100&page=1",
    );
  });
});
