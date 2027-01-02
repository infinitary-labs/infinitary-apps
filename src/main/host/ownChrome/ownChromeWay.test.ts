import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as chrome from "../chrome/findChrome";
import { type OwnChromeWayOptions, ownChromeWay } from "./ownChromeWay";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps an unlisted extension disabled in the packaged app even when a source-run override is set", () => {
  const program = join("fixture", "chrome");
  const found = vi.spyOn(chrome, "findChrome").mockReturnValue(program);
  vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", program);
  const options: Omit<OwnChromeWayOptions, "packaged"> = {
    folder: "fixture",
    appDir: "fixture",
    keyStore: undefined,
    platform: "darwin",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
    claims: () => false,
    log: () => {},
  };
  expect(ownChromeWay({ ...options, packaged: true }).way?.cannot()).toBe("not-listed");
  expect(found).toHaveBeenCalledOnce();
  expect(ownChromeWay({ ...options, packaged: false }).way?.cannot()).toBeUndefined();
  expect(found).toHaveBeenCalledOnce();
});
