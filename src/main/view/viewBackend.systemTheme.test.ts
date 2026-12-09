import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import { JoinedHome } from "@core/devices/joinedHome";
import type { CoreDispatch } from "@core/dispatcher";
import { ViewWindows } from "@core/viewWindows";
import { parseInvokeRequest } from "@shared/ipc";
import { type Appearance, appearanceSchema, DEFAULT_SHELL_PREFERENCES } from "@shared/preferences";
import { expect, it, onTestFinished, vi } from "vitest";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unusedUpdates } from "../../../tests/helpers/unusedUpdates";
import { followNativeTheme } from "../shellLooks";
import { ViewBackend } from "./viewBackend";

it.each([false, true])(
  "applies a home's resize and theme choices and answers with the fields it reads (system theme supported: %s)",
  async (supported) => {
    let windows: ViewWindows;
    const at = await home({
      changes: CONTRACT_CHANGES.names.filter(
        (name) => supported || name !== "desktop-system-theme",
      ),
      dispatch: (async (channel, args, actor) => {
        if (channel === "inf:view:answer") {
          const [id, answer] = parseInvokeRequest("inf:view:answer", args);
          return windows.answered(id, answer, actor);
        }
        throw new Error(`Unexpected ${channel}`);
      }) as CoreDispatch,
    });
    windows = new ViewWindows({
      liveToView: (id, channel, ask, change) =>
        at.connection.liveToView(id, channel, ask, change, true),
    });
    const grant = await at.join("view", "Test computer");
    const joined = new JoinedHome(scratchDir("view-system-theme-"));
    const fixed = { ...DEFAULT_SHELL_PREFERENCES.appearance, colorTheme: "dracula" } as const;
    const system = {
      themeMode: "system",
      themePalettes: { dark: "dracula", light: "one-light" },
    } as const;
    joined.setLook({
      appearance: { ...fixed, ...system },
      layout: DEFAULT_SHELL_PREFERENCES.layout,
    });
    const connected = vi.fn();
    const view = new ViewBackend({
      joined,
      onConnected: connected,
      record: { version: 1, grant, name: null, joinedAt: 1 },
      broadcast: () => {},
      notifications: { supported: () => false, focused: () => true, show: () => {} },
      onThisMac: () => {},
      onRemoved: () => {},
      updates: unusedUpdates,
    });
    onTestFinished(() => view.dispose());
    await expect.poll(() => connected.mock.calls.length, { timeout: 4000, interval: 10 }).toBe(1);

    const nativeTheme: Parameters<typeof followNativeTheme>[0] = { themeSource: "dark" };
    followNativeTheme(nativeTheme, view.look);
    const target = { deviceId: grant.deviceId, name: "Test computer" };
    const schema = supported
      ? appearanceSchema
      : appearanceSchema.omit({ themeMode: true, themePalettes: true });
    const read = await windows.ask(target, "inf:settings:appearance:get", []);
    const before = schema.parse(read.result);
    expect(before).toMatchObject(supported ? { ...fixed, ...system } : fixed);
    const resized = await windows.ask(
      target,
      "inf:settings:appearance:set",
      [{ ...before, size: 125 }],
      [{ field: "size", was: before.size }],
    );
    expect(schema.parse(resized.before)).toEqual(before);
    expect(schema.parse(resized.result)).toMatchObject({ ...before, size: 125 });
    expect(joined.look()?.appearance).toMatchObject({ ...fixed, ...system, size: 125 });
    expect(nativeTheme.themeSource).toBe("system");

    const fields = supported
      ? (["theme", "colorTheme", "themeMode", "themePalettes"] as const)
      : (["theme", "colorTheme"] as const);
    for (const [fallback, pick] of [
      [{ theme: "light" }, { theme: "light" }],
      [{ theme: "light", colorTheme: "one-light" }, { theme: "dark" }],
      [{ theme: "dark" }, { theme: "light", colorTheme: "one-light" }],
    ] as const) {
      const matching = {
        ...DEFAULT_SHELL_PREFERENCES.appearance,
        ...system,
        size: 125,
        ...fallback,
      } as const;
      await view.dispatch("inf:settings:appearance:set", [matching]);
      expect(nativeTheme.themeSource).toBe("system");
      const read = await windows.ask(target, "inf:settings:appearance:get", []);
      const previous: Appearance = schema.parse(read.result);
      const { themeMode: _mode, colorTheme: _color, ...rest } = previous;
      const requested = { ...rest, ...pick };
      const changed = await windows.ask(
        target,
        "inf:settings:appearance:set",
        [requested],
        fields.map((field) => ({ field, was: previous[field] })),
      );
      expect(schema.parse(changed.before)).toEqual(previous);
      expect(schema.parse(changed.result)).toEqual(requested);
      expect(nativeTheme.themeSource).toBe(pick.theme);
      expect(joined.look()?.appearance).toEqual({
        ...requested,
        themePalettes: system.themePalettes,
      });
    }
  },
);
