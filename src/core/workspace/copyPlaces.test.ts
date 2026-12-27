import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { COPY_MARK, CopyPlaces } from "./copyPlaces";

/** A data folder, a projects folder and a folder to choose, with plain folders standing in for projects. */
function setup() {
  const root = realpathSync(scratchDir("infinitary-places-"));
  const at = (...names: string[]) => join(root, ...names);
  for (const dir of ["data/worktrees", "code", "copies"]) mkdirSync(at(dir), { recursive: true });
  const projects: { name: string; path: string }[] = [];
  const otherDisk = new Set<string>();
  const file = at("data", "working-copies.json");
  const places = new CopyPlaces({
    file,
    dataDir: at("data"),
    worktreesDir: at("data", "worktrees"),
    projects: () => projects,
    deviceOf: (path) => (otherDisk.has(path) ? 2n : 1n),
  });
  const project = (path: string) => {
    mkdirSync(join(path, ".git"), { recursive: true });
    projects.push({ name: path.slice(root.length + 1), path });
    return path;
  };
  return { root, at, places, project, projects, otherDisk, file };
}

it("keeps no file until a folder is chosen, then keeps the file through Use default", async () => {
  const { at, places, file } = setup();
  const byDefault = { path: at("data", "worktrees"), custom: false };
  expect(await places.view()).toEqual(byDefault);
  expect(await places.choose(null)).toEqual(byDefault);
  expect(existsSync(file)).toBe(false);
  expect(await places.targetFor(at("code", "shop"), "t1")).toBeNull();

  expect(await places.choose(` ${at("copies")} `)).toEqual({ path: at("copies"), custom: true });
  expect(await places.targetFor(at("code", "shop"), "t1")).toBe(at("copies", "shop", "t1"));

  expect(await places.choose(null)).toEqual(byDefault);
  expect(await places.everChosen()).toBe(true);
  expect(await places.targetFor(at("code", "shop"), "t1")).toBeNull();
});

it("refuses in words a folder that cannot take copies, and keeps the choice before it", async () => {
  const { at, places, project, otherDisk } = setup();
  project(at("code", "shop"));
  mkdirSync(at("code", "shop", "inside"));
  mkdirSync(at("away"));
  mkdirSync(at("locked"));
  mkdirSync(at("repo", ".git"), { recursive: true });
  writeFileSync(at("plain"), "a file\n");
  otherDisk.add(at("away"));
  chmodSync(at("locked"), 0o500);
  await places.choose(at("copies"));
  const refusals: [string, string][] = [
    ["copies", m.projectsCopiesNotFullPath()],
    [at("gone"), m.projectsCopiesMissing({ path: at("gone") })],
    [at("plain"), m.projectsCopiesMissing({ path: at("plain") })],
    ["/", m.projectsCopiesWholeDisk({ path: "/" })],
    [at("away"), m.projectsCopiesWholeDisk({ path: at("away") })],
    [at("data"), m.projectsCopiesInData({ path: at("data") })],
    [at("data", "worktrees"), m.projectsCopiesInData({ path: at("data", "worktrees") })],
    [
      at("code", "shop", "inside"),
      m.projectsCopiesInProject({ path: at("code", "shop", "inside"), name: "code/shop" }),
    ],
    [at("repo"), m.projectsCopiesIsProject({ path: at("repo") })],
    [at("locked"), m.projectsCopiesNotWritable({ path: at("locked") })],
  ];
  for (const [folder, words] of refusals)
    await expect(places.choose(folder), folder).rejects.toThrow(words);
  expect(await places.view()).toEqual({ path: at("copies"), custom: true });
});

it("says a folder on another disk is on another disk", async () => {
  const { at, places, otherDisk } = setup();
  mkdirSync(at("disk", "copies"), { recursive: true });
  otherDisk.add(at("disk")).add(at("disk", "copies"));
  const path = at("disk", "copies");
  await expect(places.choose(path)).rejects.toThrow(m.projectsCopiesOtherDisk({ path }));
});

it("refuses a project's own parent folder, at the choice and at a start once the project is added later", async () => {
  const { at, places, project } = setup();
  const shop = project(at("code", "shop"));
  const words = m.projectsCopiesProjectThere({ name: "code/shop", path: shop });
  await expect(places.choose(at("code"))).rejects.toThrow(words);

  await places.choose(at("copies"));
  const later = project(at("copies", "later"));
  await expect(places.targetFor(later, "t1")).rejects.toThrow(
    m.projectsCopiesProjectThere({ name: "copies/later", path: later }),
  );
  expect(await places.targetFor(shop, "t1")).toBe(at("copies", "shop", "t1"));
});

it("refuses the parent of one of two projects with one folder name, and takes a folder beside both", async () => {
  const { at, places, project } = setup();
  const [a, b] = [project(at("a", "shop")), project(at("b", "shop"))];
  await expect(places.choose(at("a"))).rejects.toThrow(/shop/);
  await places.choose(at("copies"));
  expect(await places.targetFor(a, "t1")).toBe(at("copies", "shop", "t1"));
  expect(await places.targetFor(b, "t2")).toBe(at("copies", "shop", "t2"));
});

it("refuses a start whose project folder there is a checkout, a link, a file or another disk", async () => {
  const { at, places, otherDisk } = setup();
  await places.choose(at("copies"));
  mkdirSync(at("copies", "checkout"));
  writeFileSync(at("copies", "checkout", ".git"), "gitdir: /somewhere\n");
  mkdirSync(at("elsewhere"));
  symlinkSync(at("elsewhere"), at("copies", "link"));
  symlinkSync(at("nowhere"), at("copies", "dangling"));
  writeFileSync(at("copies", "file"), "");
  mkdirSync(at("copies", "mounted"));
  otherDisk.add(at("copies", "mounted"));
  mkdirSync(at("copies", "ordinary"));
  const refused = (name: string) =>
    places.targetFor(at("code", name), "t1").catch((caught: Error) => caught.message);
  const path = (name: string) => at("copies", name);
  expect(await refused("checkout")).toBe(
    m.projectsCopiesProjectThere({ name: "checkout", path: path("checkout") }),
  );
  for (const name of ["link", "dangling", "file"])
    expect(await refused(name)).toBe(m.projectsCopiesNotPlain({ name, path: path(name) }));
  expect(await refused("mounted")).toBe(m.projectsCopiesOtherDisk({ path: path("mounted") }));
  expect(await refused("ordinary")).toBe(join(path("ordinary"), "t1"));
});

it("stops starts in words when the saved choice cannot be read, and never counts it as the default", async () => {
  const { at, places, file } = setup();
  for (const text of ["{", '{"version":2,"folder":null}', '{"version":1}']) {
    writeFileSync(file, text);
    await expect(places.targetFor(at("code", "shop"), "t1")).rejects.toThrow(
      m.projectsCopiesUnreadable(),
    );
    expect(await places.view()).toEqual({
      path: "",
      custom: true,
      problem: m.projectsCopiesUnreadable(),
    });
  }
  expect((await places.choose(null)).custom).toBe(false);
});

it("counts a copy as the app's only while its folder, both links and every part of its mark hold", async () => {
  const { at, places } = setup();
  const copy = at("copies", "shop", "t1");
  const entry = at("code", "shop", ".git", "worktrees", "t1");
  const link = join(copy, ".git");
  const mark = { task: "t1", path: copy, data: at("data") };
  mkdirSync(copy, { recursive: true });
  mkdirSync(entry, { recursive: true });
  const whole = () => {
    writeFileSync(link, `gitdir: ${entry}\n`);
    writeFileSync(join(entry, "gitdir"), `${link}\n`);
    writeFileSync(join(entry, COPY_MARK), JSON.stringify(mark));
  };
  whole();
  expect(await places.ownsCopy(copy, "t1")).toBe(true);
  expect(await places.ownsCopy(copy, "t2")).toBe(false);

  symlinkSync(at("copies"), at("shortcut"));
  expect(await places.ownsCopy(at("shortcut", "shop", "t1"), "t1")).toBe(false);
  const breaks: [string, string, string][] = [
    ["the copy names another entry", link, `gitdir: ${entry}2\n`],
    ["the copy is no checkout", link, "words\n"],
    ["the entry names another copy", join(entry, "gitdir"), `${at("copies", "t9", ".git")}\n`],
    ["the entry names nothing", join(entry, "gitdir"), "\n"],
    ["another task", join(entry, COPY_MARK), JSON.stringify({ ...mark, task: "t2" })],
    ["another path", join(entry, COPY_MARK), JSON.stringify({ ...mark, path: at("copies") })],
    ["another data folder", join(entry, COPY_MARK), JSON.stringify({ ...mark, data: at("code") })],
    ["a mark that is no mark", join(entry, COPY_MARK), "{}"],
    ["a mark that is no JSON", join(entry, COPY_MARK), "{"],
  ];
  for (const [what, file, text] of breaks) {
    const before = readFileSync(file, "utf8");
    writeFileSync(file, text);
    expect(await places.ownsCopy(copy, "t1"), what).toBe(false);
    writeFileSync(file, before);
    expect(await places.ownsCopy(copy, "t1"), what).toBe(true);
  }
  for (const file of [link, join(entry, "gitdir"), join(entry, COPY_MARK)]) {
    chmodSync(file, 0o000);
    expect(await places.ownsCopy(copy, "t1"), `unreadable ${file}`).toBe(false);
    chmodSync(file, 0o600);
  }
  expect(await places.ownsCopy(copy, "t1")).toBe(true);
});
