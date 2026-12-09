import { JoinedHome } from "@core/devices/joinedHome";
import type { NativeTheme } from "electron";
import { expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { followNativeTheme, SwitchablePreferences } from "./shellLooks";
import { ViewLook } from "./view/viewLook";

it("uses the window's saved theme source on startup and as the active look changes", () => {
  const local = new ViewLook(new JoinedHome(scratchDir("local-look-")), () => {});
  local.setAppearance({ theme: "dark", themeMode: "system" });
  const preferences = new SwitchablePreferences();
  preferences.use(local);
  const native: Pick<NativeTheme, "themeSource"> = { themeSource: "light" };
  followNativeTheme(native, preferences);
  expect(native.themeSource).toBe("system");

  local.setAppearance({ theme: "light" });
  expect(native.themeSource).toBe("light");

  const joined = new ViewLook(new JoinedHome(scratchDir("joined-look-")), () => {});
  joined.setAppearance({ theme: "dark" });
  preferences.use(joined);
  expect(native.themeSource).toBe("dark");
  local.setAppearance({ theme: "dark", themeMode: "system" });
  expect(native.themeSource).toBe("dark");
  joined.setAppearance({ theme: "light", themeMode: "system" });
  expect(native.themeSource).toBe("system");
});
