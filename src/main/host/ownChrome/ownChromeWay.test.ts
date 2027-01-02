import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as chrome from "../chrome/findChrome";
import { type OwnChromeWayOptions, ownChromeWay } from "./ownChromeWay";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("offers an unlisted extension in packaged alphas only when Chrome is installed", () => {
  const program = join("fixture", "chrome");
  const found = vi.spyOn(chrome, "findChrome");
  const options: Omit<OwnChromeWayOptions, "packaged" | "version"> = {
    folder: "fixture",
    appDir: "fixture",
    keyStore: undefined,
    platform: "darwin",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
    claims: () => false,
    log: () => {},
  };
  const cases = [
    // version, packaged, Chrome installed, result without override, result with override
    ["1.2.3", true, true, "not-listed", "not-listed"],
    ["1.2.3", true, false, "no-chrome", "no-chrome"],
    ["1.2.3", false, true, "not-listed", undefined],
    ["1.2.3", false, false, "no-chrome", undefined],
    ["1.2.3-beta.4", true, true, "not-listed", "not-listed"],
    ["1.2.3-beta.4", true, false, "no-chrome", "no-chrome"],
    ["1.2.3-beta.4", false, true, "not-listed", undefined],
    ["1.2.3-beta.4", false, false, "no-chrome", undefined],
    ["1.2.3-alpha.4", true, true, undefined, undefined],
    ["1.2.3-alpha.4", true, false, "no-chrome", "no-chrome"],
    ["1.2.3-alpha.4", false, true, "not-listed", undefined],
    ["1.2.3-alpha.4", false, false, "no-chrome", undefined],
  ] as const;
  for (const [version, packaged, installed, withoutOverride, withOverride] of cases) {
    found.mockReturnValue(installed ? program : undefined);
    const decision = () => ownChromeWay({ ...options, packaged, version }).way?.cannot();
    const context = JSON.stringify({ version, packaged, installed });
    vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", undefined);
    expect(decision(), `${context}, no source override`).toBe(withoutOverride);
    vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", program);
    expect(decision(), `${context}, source override set`).toBe(withOverride);
  }
});
