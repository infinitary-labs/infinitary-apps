import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  fingerprintsFile,
  fingerprintsIn,
  GENERATED_PAGES,
  languageProblems,
  readSiteLanguages,
  reviewedFingerprints,
  type SiteLanguages,
  sourceOf,
  unrecordedParts,
} from "../scripts/docs-site-languages.ts";
import {
  addedRecords,
  changeBase,
  generatedJson,
  parseRecords,
  recordLine,
  reviewed,
  textAt,
} from "../scripts/review-records.ts";
import { scratchDir } from "./helpers/scratchDirs";

// INF-9217: two changes that each edited a different part of one English docs
// page, and recorded its translations, clashed in every translation on the one
// fingerprint line both rewrote, so a batch left one of them out. INF-17300's
// part batch-fingerprints: two changes to one part no longer clash either,
// since the batch computes the combined part's fingerprint from the re-reads
// each change recorded, and only from those. Each case combines two such
// changes to the site's own pages with real git, as a batch does.

const site = readSiteLanguages();
const [, language] = [...site.languages][0] ?? [];
const name = [...(language?.pages.keys() ?? [])].find(
  (page) => !GENERATED_PAGES.has(page) && (site.english.get(page) ?? "").split(/^## /m).length > 3,
);
if (!language || !name) throw new Error("no translated page has three sections");
const english = site.english.get(name) ?? "";
const page = `${language.segment}/${name}`;
const parts = Object.keys(sourceOf(english));

/** The page with a line added just before its nth heading (from 0), so at the end of the part before it. */
function beforeHeading(text: string, heading: number, line: string): string {
  let fenced = false;
  let seen = -1;
  const lines = text.split("\n");
  const at = lines.findIndex((each) => {
    if (each.startsWith("```")) fenced = !fenced;
    if (!fenced && /^#{1,6} /.test(each)) seen += 1;
    return seen === heading;
  });
  if (at === -1) throw new Error(`the page has no heading ${heading}`);
  return [...lines.slice(0, at), line, "", ...lines.slice(at)].join("\n");
}

/** The page with a line added right under its first heading. */
function underHeading(text: string, line: string): string {
  return text.replace(/^(#{1,6} .*)$/m, `$1\n\n${line}`);
}

/** Combines two versions of a file from their common one with git's own three-way merge; throws on a clash. */
function combine(base: string, ours: string, theirs: string): string {
  const dir = scratchDir("docs-site-languages-merges-");
  const files = [base, ours, theirs].map((text, index) => {
    const file = join(dir, `${index}.md`);
    writeFileSync(file, text);
    return file;
  });
  return execFileSync("git", ["merge-file", "-p", files[1] ?? "", files[0] ?? "", files[2] ?? ""], {
    encoding: "utf8",
  });
}

/** One change to the English page, with the records its translator's stamp adds. */
function change(edited: string) {
  const before = sourceOf(english);
  const now = sourceOf(edited);
  const moved = parts.filter((part) => now[part] !== before[part]);
  const text = (source: string, part: string) => {
    const lines = source.split("\n");
    const heads = [0, ...lines.flatMap((line, at) => (/^#{1,6} /.test(line) ? [at] : []))];
    const index = parts.indexOf(part);
    return lines.slice(heads[index], heads[index + 1]).join("\n");
  };
  return {
    english: edited,
    moved,
    records: parseRecords(
      moved.map((part) => recordLine(`${page} ${part}`, text(english, part), text(edited, part))),
    ),
  };
}

/** The site with the combined English page and the fingerprints a batch kept, one change's whole copy. */
function batch(combined: string, kept: Record<string, string>): SiteLanguages {
  return {
    ...site,
    english: new Map(site.english).set(name ?? "", combined),
    recorded: new Map(site.recorded).set(page, kept),
  };
}

const onPage = (problems: string[]) => problems.filter((problem) => problem.includes(page));

describe("the docs site's translated pages in a batch", () => {
  it("combine two changes to neighbouring parts of one English page with no clash, even before a batch writes them", () => {
    const [ours, theirs] = [1, 2].map((heading) =>
      change(beforeHeading(english, heading, `An English sentence before heading ${heading}.`)),
    );
    if (!ours || !theirs) throw new Error("two changes");
    const file = (text: string) => generatedJson({ [language.segment]: sourceOf(text) });
    const fingerprints = combine(file(english), file(ours.english), file(theirs.english));
    const combined = combine(english, ours.english, theirs.english);
    expect(JSON.parse(fingerprints)[language.segment]).toEqual(sourceOf(combined));
  });

  it("compute a part two changes both edited from the re-reads both recorded", () => {
    const first = change(underHeading(english, "A sentence one change adds."));
    const second = change(beforeHeading(english, 1, "A sentence another change adds."));
    expect(second.moved).toEqual(first.moved);
    const combined = combine(english, first.english, second.english);
    const kept = batch(combined, sourceOf(first.english));
    expect(onPage(languageProblems(kept)).join("\n")).toContain("written from an earlier");
    const records = [...first.records, ...second.records];
    const written = reviewedFingerprints(kept, () => english, records);
    expect(written.recorded.get(page)).toEqual(sourceOf(combined));
    expect(onPage(languageProblems({ ...kept, recorded: written.recorded }))).toEqual([]);
    expect(onPage(unrecordedParts(kept, () => english, records))).toEqual([]);
  }, 10_000);

  it("leave a part stale when a change to it recorded no re-read", () => {
    const first = change(underHeading(english, "A sentence one change adds."));
    const second = change(beforeHeading(english, 1, "A sentence another change adds."));
    const combined = combine(english, first.english, second.english);
    const kept = batch(combined, sourceOf(first.english));
    const written = reviewedFingerprints(kept, () => english, first.records);
    expect(onPage(written.held)).toEqual([`${page} ${first.moved[0]}`]);
    expect(onPage(languageProblems({ ...kept, recorded: written.recorded })).join("\n")).toContain(
      "written from an earlier",
    );
    expect(onPage(unrecordedParts(kept, () => english, first.records))).toEqual([
      `${page} ${first.moved[0]}`,
    ]);
  });

  // A language added by one change, translated from the English before another change edited it.
  it("leave a new translation stale when another change moved its English past it", () => {
    const edit = change(underHeading(english, "A sentence added beside the new language."));
    const moved = edit.moved[0] ?? "";
    const added = parseRecords([recordLine(`${page} ${moved}`, "as read", "as read")]);
    const kept = batch(edit.english, sourceOf(english));
    expect(onPage(reviewedFingerprints(kept, () => english, added).held)).toEqual([
      `${page} ${moved}`,
    ]);
  });
});

/**
 * The rule: when git merges two changes to a docs page without a clash, each language holds the
 * fingerprints its own translation was given, whichever side added a language. Outside pull request
 * #4133 broke it: main had added pt-PT and reworded another part of the page, and git handed pt-BR's
 * new value to pt-PT, which then read as translated while pt-BR read as behind.
 */
describe("a page's fingerprints once git merges two changes to it", () => {
  const SIDES = ["main", "change"] as const;
  type Side = (typeof SIDES)[number];
  const EDITS = [
    "nobody edits",
    ...SIDES.flatMap((side) => [`${side} rewords`, `${side} removes`, `${side} adds after`]),
  ];
  const HAD = ["de", "pt-br", "ru"];
  /** A language either side may add: before, between and after the ones the page has. */
  const ADDED = [undefined, "af", "pt-pt", "zu"];
  /** What happened to each of the page's three parts, and the language each side added. */
  type Case = { edits: string[]; adds: Record<Side, string | undefined> };

  const pairs = <One, Other>(ones: readonly One[], others: readonly Other[]) =>
    ones.flatMap((one) => others.map((other) => [one, other] as const));
  const cases: Case[] = pairs(pairs(pairs(EDITS, EDITS), EDITS), pairs(ADDED, ADDED))
    .map(([[[first, second], third], [main, change]]) => ({
      edits: [first, second, third],
      adds: { main, change },
    }))
    .filter(({ adds }) => adds.main === undefined || adds.main !== adds.change);

  /** The fingerprints a language translated from the English these sides left holds. */
  const translated = ({ edits }: Case, sides: readonly Side[]) =>
    Object.fromEntries(
      edits.flatMap((edit, at) => {
        const did = (what: string) => sides.some((side) => edit === `${side} ${what}`);
        const part = did("removes") ? [] : [[`#part-${at}`, did("rewords") ? "new" : `old ${at}`]];
        return did("adds after") ? [...part, [`#added-${at}`, "new"]] : part;
      }),
    );
  /** The page's fingerprints with these sides' work in: a language one side added knows that side's English alone. */
  const fingerprints = (one: Case, sides: readonly Side[]) =>
    Object.fromEntries(
      [
        ...HAD.map((tag) => [tag, translated(one, sides)] as const),
        ...sides.flatMap((side) => {
          const tag = one.adds[side];
          return tag ? [[tag, translated(one, [side])] as const] : [];
        }),
      ].toSorted(([a], [b]) => (a < b ? -1 : 1)),
    );

  it("stay each language's own in every case of three parts and a language added by either side", () => {
    const root = scratchDir("docs-site-fingerprints-merge-");
    const git = (args: string[], input = "") =>
      spawnSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 2 ** 28 }).stdout;
    git(["init", "-q", "--bare"]);
    // Each case is a file of its own, so one merge tries them all.
    const version = (name: string, sides: readonly Side[], from = "") =>
      [
        `commit refs/heads/${name}\ncommitter t <t@localhost> 0 +0000\ndata 0\n${from}`,
        ...cases.map((one, at) => {
          const text = fingerprintsFile(fingerprints(one, sides));
          return `M 100644 inline ${at}\ndata ${Buffer.byteLength(text)}\n${text}`;
        }),
        "",
      ].join("\n");
    const left = "from refs/heads/left\n";
    git(
      ["fast-import", "--quiet"],
      version("left", []) + version("main", ["main"], left) + version("change", ["change"], left),
    );
    const merge = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "main", "change"];
    const [tree, ...clashed] = git(merge).trim().split("\n");
    const merged = cases.flatMap((one, at) => (clashed.includes(`${at}`) ? [] : [{ one, at }]));
    const texts = git(
      ["cat-file", "--batch=next file"],
      merged.map(({ at }) => `${tree}:${at}\n`).join(""),
    ).split("next file\n");
    const wrong = merged.flatMap(({ one }, at) => {
      const holds = fingerprintsIn(JSON.parse(texts[at + 1] ?? ""));
      return isDeepStrictEqual(holds, fingerprints(one, SIDES)) ? [] : [{ ...one, holds }];
    });
    expect({ wrong: wrong.length, first: wrong[0] }).toEqual({ wrong: 0, first: undefined });
    expect(merged.length).toBeGreaterThan(cases.length / 2);
  }, 30_000);
});

// The same part's rule that a record vouches only for the change that added
// it, read by the real reader from a scratch repository's history.
describe("the records a change added", () => {
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@localhost",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@localhost",
  };
  const RECORDS = "docs-site/reviews";
  const was = "The app asks before it sends.\nA card waits for you.";
  const now = "The app asks before it sends.\nA card waits for your click.";

  /** A repository where main holds an earlier change's record of the words it left behind. */
  function repository() {
    const root = scratchDir("review-records-base-");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
    const commit = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(root, file, ".."), { recursive: true });
        writeFileSync(join(root, file), text);
      }
      git("add", "-A");
      git("commit", "-q", "-m", `change ${Object.keys(files).join(" ")}`);
    };
    git("init", "-q", "-b", "main");
    commit({ "page.md": now, [`${RECORDS}/inf-first.txt`]: `${recordLine("page", was, now)}\n` });
    commit({ "page.md": was });
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "-b", "inf/later");
    return { root, git, commit };
  }

  const accepted = (root: string, after: string) => {
    const base = changeBase(root);
    if (!base) throw new Error("the branch left main");
    return reviewed("page", was, after, addedRecords(root, RECORDS, base));
  };

  it("never take main's older record for a line this change brought back unread", () => {
    const { root, commit } = repository();
    commit({ "page.md": now });
    expect(accepted(root, now)).toBe(false);
    // A branch name used again appends to main's file, whose older line still vouches for nothing.
    const older = readFileSync(join(root, RECORDS, "inf-first.txt"), "utf8");
    writeFileSync(
      join(root, RECORDS, "inf-first.txt"),
      `${older}${recordLine("another page", was, now)}\n`,
    );
    expect(accepted(root, now)).toBe(false);
    // Written again under another branch's name, or appended to the old file, it is this change's own.
    writeFileSync(join(root, RECORDS, "inf-later.txt"), `${recordLine("page", was, now)}\n`);
    expect(accepted(root, now)).toBe(true);
    rmSync(join(root, RECORDS, "inf-later.txt"));
    writeFileSync(
      join(root, RECORDS, "inf-first.txt"),
      `${recordLine("page", was, now)}\n`.repeat(2),
    );
    expect(accepted(root, now)).toBe(true);
  });

  it("count a change recorded on an older main after main gained another change to the part", () => {
    const { root, git, commit } = repository();
    commit({ "page.md": now, [`${RECORDS}/inf-later.txt`]: `${recordLine("page", was, now)}\n` });
    git("checkout", "-q", "main");
    const added = `An opening line.\n${was}`;
    commit({
      "page.md": added,
      [`${RECORDS}/inf-other.txt`]: `${recordLine("page", was, added)}\n`,
    });
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("merge", "-q", "--no-edit", "inf/later");
    const base = changeBase(root) ?? "";
    expect(base).toBe(git("rev-parse", "origin/main").trim());
    expect(
      reviewed("page", added, `An opening line.\n${now}`, addedRecords(root, RECORDS, base)),
    ).toBe(true);
  });

  it("stop on a version they cannot read, rather than take the file as absent", () => {
    const { root, git } = repository();
    // As a clone without file contents whose download fails: the tree names a file that cannot be read.
    const blob = git("rev-parse", "HEAD:page.md").trim();
    rmSync(join(root, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    expect(() => textAt(root, "HEAD", "page.md")).toThrow();
    expect(textAt(root, "HEAD", "no-such-page.md")).toBe("");
  });
});
