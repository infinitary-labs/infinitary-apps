import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as chrome from "../chrome/findChrome";
import { type OwnChromeWayOptions, ownChromeWay } from "./ownChromeWay";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(["chrome", "edge"] as const)(
  "offers an unlisted extension in packaged alphas only when %s is installed",
  (browser) => {
    const program = join("fixture", "chrome");
    const chromes = vi.spyOn(chrome, "findChrome");
    const edges = vi.spyOn(chrome, "findInstalledBrowser");
    const [found, other] = browser === "chrome" ? [chromes, edges] : [edges, chromes];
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
      // version, packaged, the browser installed, result without override, result with override
      ["1.2.3", true, true, "not-listed", "not-listed"],
      ["1.2.3", true, false, "not-installed", "not-installed"],
      ["1.2.3", false, true, "not-listed", undefined],
      ["1.2.3", false, false, "not-installed", undefined],
      ["1.2.3-beta.4", true, true, "not-listed", "not-listed"],
      ["1.2.3-beta.4", true, false, "not-installed", "not-installed"],
      ["1.2.3-beta.4", false, true, "not-listed", undefined],
      ["1.2.3-beta.4", false, false, "not-installed", undefined],
      ["1.2.3-alpha.4", true, true, undefined, undefined],
      ["1.2.3-alpha.4", true, false, "not-installed", "not-installed"],
      ["1.2.3-alpha.4", false, true, "not-listed", undefined],
      ["1.2.3-alpha.4", false, false, "not-installed", undefined],
    ] as const;
    for (const [version, packaged, installed, withoutOverride, withOverride] of cases) {
      found.mockReturnValue(installed ? program : undefined);
      // The other browser says nothing of this one.
      other.mockReturnValue(installed ? undefined : program);
      const decision = () => ownChromeWay({ ...options, packaged, version }).way?.cannot(browser);
      const context = JSON.stringify({ version, packaged, installed });
      vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", undefined);
      expect(decision(), `${context}, no source override`).toBe(withoutOverride);
      vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", program);
      expect(decision(), `${context}, source override set`).toBe(withOverride);
    }
  },
);
