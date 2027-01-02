import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir, socketScratchDir } from "../../../tests/helpers/scratchDirs";
import { dropTempLinks, removeTempLinks, taskTempEnv, withTaskTemp } from "./taskTempEnv";

// Intent: issue #4068 - two tasks on one computer wrote one file name to $TMPDIR, and each read
// the other's words (docs/task-retention.md, "What its programs take as their temporary folder").

const NAMES = ["TMPDIR", "TMP", "TEMP"] as const;
const SYSTEMS = ["darwin", "linux", "win32"] as const;
/** A Windows computer makes no link, and may refuse to. */
const linkIt = it.skipIf(process.platform === "win32");

/** A home, and a data folder in it whose path holds a space, as a Mac's does. */
function computer() {
  const home = scratchDir("inf-task-temp-");
  const temp = (task: string) => {
    const folder = join(home, "App data", "crewmates", task, "temp");
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  return { home, temp };
}

describe("a task's temporary folder as its commands are given it", () => {
  it("keeps one file name apart for two tasks, in each variable on each system", async () => {
    for (const platform of SYSTEMS) {
      const { home, temp } = computer();
      for (const name of NAMES) {
        const folder = async (task: string) =>
          (await taskTempEnv(temp(task), { platform, home }))[name] ?? "";
        writeFileSync(join(await folder("one"), "story.json"), "one's words");
        writeFileSync(join(await folder("two"), "story.json"), "two's words");
        expect(readFileSync(join(await folder("one"), "story.json"), "utf8")).toBe("one's words");
        expect(readFileSync(join(temp("one"), "story.json"), "utf8")).toBe("one's words");
      }
    }
  });

  linkIt("is named short and without a space where its own path would break programs", async () => {
    const mac = computer();
    const link =
      (await taskTempEnv(mac.temp("one"), { platform: "darwin", home: mac.home })).TMPDIR ?? "";
    expect(dirname(link)).toBe(join(mac.home, "Library", "Infinitary", "temp"));
    expect(link.slice(mac.home.length)).toMatch(/^\/Library\/Infinitary\/temp\/[0-9a-f]{12}$/);

    // Past 74 bytes Chromium ends on Linux, so a longer path is linked and one of 74 is not.
    const root = socketScratchDir("t-");
    const padded = (bytes: number) => join(root, "a".repeat(bytes - Buffer.byteLength(root) - 1));
    const linux = async (temp: string) =>
      (await taskTempEnv(temp, { platform: "linux", home: root })).TMPDIR;
    expect(await linux(padded(74))).toBe(padded(74));
    expect(await linux(padded(75))).toContain("/.infinitary/temp/");
  });

  linkIt("is made again under the same name once a cleaner took its link", async () => {
    const { home, temp } = computer();
    const place = { platform: "darwin", home } as const;
    const link = (await taskTempEnv(temp("one"), place)).TMPDIR ?? "";
    rmSync(dirname(link), { recursive: true });
    expect((await taskTempEnv(temp("one"), place)).TMPDIR).toBe(link);
    writeFileSync(join(link, "story.json"), "words");
    expect(existsSync(join(temp("one"), "story.json"))).toBe(true);
  });

  linkIt("gives the folder itself where its link's name leads elsewhere", async () => {
    const { home, temp } = computer();
    const place = { platform: "darwin", home } as const;
    const link = (await taskTempEnv(temp("one"), place)).TMPDIR ?? "";
    rmSync(link);
    symlinkSync(home, link);
    expect((await taskTempEnv(temp("one"), place)).TMPDIR).toBe(temp("one"));
  });

  linkIt("loses its link once the folder is gone, and no other", async () => {
    const { home, temp } = computer();
    const place = { platform: "darwin", home } as const;
    const gone = (await taskTempEnv(temp("one"), place)).TMPDIR ?? "";
    const open = (await taskTempEnv(temp("two"), place)).TMPDIR ?? "";
    const links = dirname(gone);
    writeFileSync(join(links, "notes"), "a person's own");
    symlinkSync(join(home, "nowhere"), join(links, "a-person's-link"));
    rmSync(temp("one"), { recursive: true });
    await dropTempLinks(place);
    expect(readdirSync(links).sort()).toEqual(
      ["a-person's-link", "notes", open.slice(links.length + 1)].sort(),
    );
    expect(readlinkSync(open)).toBe(temp("two"));
  });

  linkIt(
    "leaves nothing of its links once the app's work is gone, and keeps a person's file",
    async () => {
      for (const note of [false, true]) {
        const { home, temp } = computer();
        const place = { platform: "darwin", home } as const;
        const links = dirname((await taskTempEnv(temp("one"), place)).TMPDIR ?? "");
        if (note) writeFileSync(join(links, "notes"), "a person's own");
        rmSync(temp("one"), { recursive: true });
        await removeTempLinks(place);
        expect(existsSync(join(home, "Library", "Infinitary"))).toBe(note);
        if (note) expect(readdirSync(links)).toEqual(["notes"]);
      }
    },
  );

  it("is laid over a shell's own environment, and never in a container", async () => {
    const temp = join(scratchDir("inf-task-temp-shell-"), "temp");
    const shell = { env: { KEY: "1", TMPDIR: "/tmp" }, path: ["/bin"] };
    expect(await withTaskTemp(shell, temp)).toEqual({
      env: { KEY: "1", TMPDIR: temp, TMP: temp, TEMP: temp },
      path: ["/bin"],
    });
    expect((await withTaskTemp(undefined, temp))?.env.TMPDIR).toBe(temp);
    const inside = { ...shell, enter: "docker exec box" };
    expect(await withTaskTemp(inside, temp)).toBe(inside);
  });
});
