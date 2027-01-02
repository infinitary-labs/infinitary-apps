import { expect, it } from "vitest";
import { appOfProgram, programsFrom } from "./macApps";
import { pastes, readKeys, refusedApp, refusedKeys } from "./rules";

it("refuses Infinitary in every flavor and name, its helpers included, and no app that only sounds alike", () => {
  for (const id of [
    "com.getinfinitary.infinitary",
    "com.getinfinitary.infinitary.dev",
    "COM.getinfinitary.Infinitary.helper",
    "com.kunchenguid.firstmate3000",
  ])
    expect(refusedApp(id), id).toContain("Infinitary");
  expect(refusedApp("com.getinfinitary.infinitaryother")).toBeUndefined();
  expect(refusedApp("com.apple.TextEdit")).toBeUndefined();
});

it.each([
  ["cmd+s", { key: "s", modifiers: ["cmd"] }, false],
  ["Enter", { key: "return", modifiers: [] }, false],
  ["cmd+V", { key: "v", modifiers: ["cmd"] }, true],
  ["command+shift+option+v", { key: "v", modifiers: ["cmd", "shift", "option"] }, true],
  ["shift+cmd+5", { key: "5", modifiers: ["shift", "cmd"] }, true],
  ["cmd+tab", { key: "tab", modifiers: ["cmd"] }, true],
  ["ctrl+cmd+q", { key: "q", modifiers: ["ctrl", "cmd"] }, true],
  ["ctrl+a", { key: "a", modifiers: ["ctrl"] }, false],
])("reads %s", (text, keys, refused) => {
  expect(readKeys(text)).toEqual(keys);
  expect(refusedKeys(keys) !== undefined).toBe(refused);
});

it("reads no key from words, and a menu's Paste as the clipboard", () => {
  for (const text of ["", "cmd", "hyper+s", "save it"]) expect(readKeys(text)).toBeUndefined();
  expect(pastes(["Edit", "Paste and Match Style"])).toBe(true);
  expect(pastes(["Edit", "Pasteboard Options"])).toBe(false);
});

it("finds the app a program belongs to, not one of its helpers", () => {
  const programs = programsFrom(
    "  12     1 /Applications/My Notes.app/Contents/MacOS/My Notes\n  13    12 /Applications/My Notes.app/Contents/Frameworks/Helper.xpc/Contents/MacOS/Helper\n",
  );
  expect(programs.map(({ path }) => appOfProgram(path))).toEqual([
    "/Applications/My Notes.app",
    undefined,
  ]);
});
