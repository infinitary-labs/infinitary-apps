import { describe, expect, it } from "vitest";
import { ForgeError } from "../../forge";
import { OversizedRead } from "./client";
import { readGitLabMergeRequestComments } from "./comments";

// Intent: issue #2170, reading a merge request's review discussions and waking
// the crewmate on new comments: the comment wake reads GitLab's discussions -
// who wrote each note and where, never its words.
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
        author: user(77, "ci-runner"),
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
    expect(asked).toEqual([`${MR}/discussions?per_page=20&page=1`]);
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
        relation: "cannot-write",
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

  it("leaves out notes already read, and asks nobody's role when none is new", async () => {
    const { get, roleOf, lookups } = reader();
    const seen = new Set([9001, 9002, 9003, 9005, 9006]);
    expect(await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf, seen)).toEqual([]);
    expect(lookups).toEqual([]);
    const some = await readGitLabMergeRequestComments(
      get,
      MR,
      async () => ME,
      roleOf,
      new Set([9001, 9002]),
    );
    expect(some.map((comment) => comment.id)).toEqual([9003, 9005, 9006]);
    expect(lookups).toEqual([REPORTER, 77]);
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

  // The bug this guards: a lookup that failed for a moment counted a maintainer
  // as one who cannot write, and the watcher kept the note as seen, so it never
  // woke with the right relation.
  it.each(["transient", "sign-in"] as const)(
    "leaves an author's notes to the next reading after a %s lookup failure, and names the others",
    async (failure) => {
      const { get, roleOf } = reader();
      const failing = async (id: number) => {
        if (id === WRITER) throw new ForgeError(failure, "gitlab.example.com could not answer");
        return roleOf(id);
      };
      const first = await readGitLabMergeRequestComments(get, MR, async () => ME, failing);
      expect(first.map((comment) => comment.id)).toEqual([9002, 9003, 9005, 9006]);
      expect(first.incomplete).toMatch(/access could not be read/);
      const next = await readGitLabMergeRequestComments(
        get,
        MR,
        async () => ME,
        roleOf,
        new Set(first.map((comment) => comment.id)),
      );
      expect(next.map(({ id, relation }) => ({ id, relation }))).toEqual([
        { id: 9001, relation: "can-write" },
      ]);
      expect(next.incomplete).toBeUndefined();
    },
  );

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
    // A list that never ends is reported incomplete, never taken for an empty one.
    const unfinished = await readGitLabMergeRequestComments(endless, MR, async () => ME, roleOf);
    expect(unfinished).toHaveLength(0);
    expect(unfinished.incomplete).toMatch(/run past 50 pages/);
  });

  it("takes no name for a bot, and tells the app's own story notes from notes that quote them", async () => {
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
        note(
          5,
          "Agreed.\n\n> <!-- infinitary-story:invite:start -->\n> The story.",
          user(ME, "me"),
        ),
      ],
    ]);
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(read.map(({ id, relation, story }) => ({ id, relation, story }))).toEqual([
      { id: 1, relation: "cannot-write", story: undefined },
      { id: 2, relation: "you", story: true },
      { id: 3, relation: "you", story: undefined },
      { id: 4, relation: "can-write", story: undefined },
      { id: 5, relation: "you", story: undefined },
    ]);
  });

  // The captain chose bounded recovery: a page over the read bound is read
  // again in narrower pages, so one large note does not hide the others.
  it("reads a page over the byte bound again in narrower pages, and leaves out only a discussion too large alone", async () => {
    const all = Array.from({ length: 12 }, (_, index) => ({
      id: `d${index}`,
      individual_note: true,
      notes: [
        {
          id: 200 + index,
          body: "words",
          system: false,
          author: user(WRITER, "maintainer"),
          created_at: "2026-12-01T09:00:00.000Z",
          updated_at: "2026-12-01T09:00:00.000Z",
        },
      ],
    }));
    const asked: string[] = [];
    // Past 3 discussions a page is too large, and the 8th (index 7) is too large alone.
    const get = async (path: string) => {
      asked.push(path);
      const query = new URL(`https://x${path}`).searchParams;
      const size = Number(query.get("per_page"));
      const page = Number(query.get("page"));
      const slice = all.slice((page - 1) * size, page * size);
      if (slice.length > 3 || slice.some((entry) => entry.id === "d7"))
        throw new OversizedRead("too large");
      return { body: slice, next: page * size < all.length ? page + 1 : null };
    };
    const { roleOf } = reader();
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(read.map((comment) => comment.id)).toEqual([
      200, 201, 202, 203, 204, 205, 206, 208, 209, 210, 211,
    ]);
    // A discussion left out makes the reading incomplete, while the others still come.
    expect(read.incomplete).toMatch(/too large to read alone/);
    expect(asked[0]).toContain("per_page=20&page=1");
    expect(asked.some((path) => path.includes("per_page=1&"))).toBe(true);
  });

  // The captain chose bounded recovery with a call bound: a reading that
  // runs out of reads keeps the notes it read, and is never taken for complete.
  it("keeps the notes already read when its reads run out, and says the reading is incomplete with notes found or not", async () => {
    const first = Array.from({ length: 3 }, (_, index) => ({
      id: `d${index}`,
      notes: [{ id: 300 + index, body: "words", author: user(WRITER, "maintainer") }],
    }));
    const get = async (path: string) => {
      const query = new URL(`https://x${path}`).searchParams;
      if (query.get("page") === "1" && query.get("per_page") === "20")
        return { body: first, next: 2 };
      throw new OversizedRead("too large");
    };
    const { roleOf } = reader();
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    expect(read.map((comment) => comment.id)).toEqual([300, 301, 302]);
    expect(read.incomplete).toMatch(/too many reads/);
    const none = await readGitLabMergeRequestComments(
      get,
      MR,
      async () => ME,
      roleOf,
      new Set([300, 301, 302]),
    );
    expect(none).toHaveLength(0);
    expect(none.incomplete).toMatch(/too many reads/);
  });

  // The same bound reached in the middle of a narrowed page keeps what that page had already read.
  it("keeps the discussions a narrowed page read before the reads ran out", async () => {
    const all = Array.from({ length: 1000 }, (_, index) => ({
      id: `d${index}`,
      notes: [{ id: 1000 + index, body: "words", author: user(WRITER, "maintainer") }],
    }));
    const get = async (path: string) => {
      const query = new URL(`https://x${path}`).searchParams;
      const size = Number(query.get("per_page"));
      const page = Number(query.get("page"));
      // The first page reads whole; every later one is too large until it is one discussion.
      if (size === 20 && page === 1) return { body: all.slice(0, 20), next: 2 };
      if (size > 1) throw new OversizedRead("too large");
      return { body: all.slice(page - 1, page), next: page < all.length ? page + 1 : null };
    };
    const { roleOf } = reader();
    const read = await readGitLabMergeRequestComments(get, MR, async () => ME, roleOf);
    // 400 reads: the first page, 15 pages at 25 reads each, and 19 discussions of the next one.
    expect(read).toHaveLength(20 + 15 * 20 + 19);
    expect(read.incomplete).toMatch(/too many reads/);
    expect(read[0]?.id).toBe(1000);
  });
});
