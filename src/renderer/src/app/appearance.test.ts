import { afterEach, describe, expect, it, vi } from "vitest";
import { followSystemTheme } from "./preferences";
import { useShellStore } from "./store";
import { resetShell } from "./storeTestKit";

describe("appearance saves", () => {
  const SAVED = {
    theme: "dark",
    size: 100,
    washStrength: 0,
    showCrewModelNames: true,
  } as const;

  function arrange(write: (appearance: Record<string, unknown>) => Promise<unknown>) {
    const sent: Record<string, unknown>[] = [];
    const wash: string[] = [];
    // The window's own page: no card overlay mark on it (src/renderer/src/overlay/overlayPage.ts).
    vi.stubGlobal("document", {
      documentElement: {
        style: { setProperty: (_name: string, value: string) => wash.push(value) },
        hasAttribute: () => false,
      },
    });
    vi.stubGlobal("window", {
      infinitary: {
        settings: {
          getAppearance: async () => SAVED,
          setAppearance: (appearance: Record<string, unknown>) => {
            sent.push(appearance);
            return write(appearance);
          },
        },
      },
    });
    useShellStore.getState().applyAppearance(SAVED);
    return { sent, wash };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    resetShell();
  });

  it.each([true, false])(
    "resolves system appearance before rendering and follows the local display, initially dark=%s",
    async (dark) => {
      const { sent } = arrange(async (value) => value);
      const media = Object.assign(new EventTarget(), { matches: dark });
      Object.assign(window, {
        matchMedia: (query: string) => {
          expect(query).toBe("(prefers-color-scheme: dark)");
          return media;
        },
      });
      const stop = followSystemTheme();
      const shell = useShellStore.getState;
      const themePalettes = { light: "rose-pine-dawn", dark: "rose-pine-moon" };
      shell().applyAppearance({ ...SAVED, themeMode: "system", themePalettes });
      expect(shell()).toMatchObject({
        theme: dark ? "dark" : "light",
        colorTheme: dark ? themePalettes.dark : themePalettes.light,
      });
      media.matches = !dark;
      media.dispatchEvent(new Event("change"));
      expect(shell()).toMatchObject({
        theme: dark ? "light" : "dark",
        colorTheme: dark ? themePalettes.light : themePalettes.dark,
      });
      expect(sent).toEqual([]);
      shell().setSize(125);
      await vi.waitFor(() =>
        expect(sent[0]).toMatchObject({ ...SAVED, themeMode: "system", themePalettes, size: 125 }),
      );
      shell().setColorTheme("dracula");
      media.matches = dark;
      media.dispatchEvent(new Event("change"));
      expect(shell()).toMatchObject({ theme: "dark", colorTheme: "dracula", themeMode: null });
      await vi.waitFor(() =>
        expect(sent[1]).toMatchObject({ theme: "dark", colorTheme: "dracula", themePalettes }),
      );
      expect(sent[1]?.themeMode).toBeUndefined();
      stop();
    },
  );

  it("writes each system palette independently and keeps both through a fixed pick", async () => {
    const { sent } = arrange(async (value) => value);
    const shell = useShellStore.getState;
    shell().setTheme("system");
    shell().setThemePalette("light", "one-light");
    shell().setThemePalette("dark", "dracula");
    shell().setThemePalette("light", "dracula");
    shell().setTheme("light");
    shell().setTheme("system");
    await vi.waitFor(() => expect(sent).toHaveLength(5));
    expect(sent[4]).toMatchObject({
      theme: "light",
      themeMode: "system",
      themePalettes: { light: "one-light", dark: "dracula" },
    });
    shell().setSystemTheme("light");
    expect(shell().colorTheme).toBe("one-light");
    shell().setThemePalette("light", null);
    await vi.waitFor(() => expect(sent[5]?.themePalettes).toEqual({ dark: "dracula" }));
    expect(shell()).toMatchObject({ theme: "light", colorTheme: null });
  });

  it("says why a theme was refused beside Theme and shows the saved theme again", async () => {
    arrange(async () => {
      throw new Error("Could not save this setting: Locked.");
    });
    useShellStore.getState().setTheme("light");
    expect(useShellStore.getState().theme).toBe("light");
    await vi.waitFor(() =>
      expect(useShellStore.getState().appearanceError).toEqual({
        choice: "theme",
        message: "Could not save this setting: Locked.",
      }),
    );
    expect(useShellStore.getState().theme).toBe("dark");
  });

  // The Size picker once waited for the core's answer before showing a
  // choice, so a pill clicked while the save was unanswered fell back to the
  // old size; a journey that checked it right after the click failed
  // ("Clicking the checkbox did not change its state").
  it("shows a chosen size at once, and the saved size again when it is refused", async () => {
    let refuse!: (error: Error) => void;
    arrange(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    useShellStore.getState().setSize(150);
    const atOnce = useShellStore.getState().size;
    await vi.waitFor(() => expect(refuse).toBeDefined());
    const unanswered = useShellStore.getState().size;
    // Answered before any assertion, so a failure here never holds the next test's write.
    refuse(new Error("Could not save this setting: Locked."));
    await vi.waitFor(() =>
      expect(useShellStore.getState().appearanceError).toEqual({
        choice: "size",
        message: "Could not save this setting: Locked.",
      }),
    );
    expect(atOnce, "the picker shows the size as it is clicked").toBe(150);
    expect(unanswered, "the size stays shown while its save is unanswered").toBe(150);
    expect(useShellStore.getState().size, "a refused size shows the saved one again").toBe(
      SAVED.size,
    );
  });

  it("writes the next choice over the saved look, and a saved write clears the refusal", async () => {
    let refuse = true;
    const { sent, wash } = arrange(async (appearance) => {
      if (refuse) {
        refuse = false;
        throw new Error("Could not save this setting: Locked.");
      }
      return appearance;
    });
    useShellStore.getState().setTheme("light");
    useShellStore.getState().setWashStrength(40);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    // The refused light theme is never carried into the wash's write.
    expect(sent[1]).toMatchObject({ theme: "dark", washStrength: 40 });
    await vi.waitFor(() => expect(useShellStore.getState().appearanceError).toBeNull());
    expect(useShellStore.getState()).toMatchObject({ theme: "dark", washStrength: 40 });
    expect(wash.at(-1)).toBe("40%");
  });

  it("lets a push behind the window's own write give way to that write's answer", async () => {
    let answer!: (appearance: unknown) => void;
    const { wash } = arrange(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    useShellStore.getState().setShowCrewModelNames(false);
    await vi.waitFor(() => expect(answer).toBeDefined());
    // An echo of an older look while the write is unanswered changes nothing shown.
    useShellStore.getState().applyAppearance(SAVED);
    expect(useShellStore.getState().showCrewModelNames).toBe(false);
    const painted = wash.length;
    answer({ ...SAVED, showCrewModelNames: false });
    // The shown look already matches the answer, so only the wash the settled
    // write paints says it has landed; the save settles some promise turns
    // after its answer, and a push sent before then still gives way.
    await vi.waitFor(() => expect(wash.length).toBeGreaterThan(painted));
    expect(useShellStore.getState().showCrewModelNames).toBe(false);
    useShellStore.getState().applyAppearance({ ...SAVED, theme: "light" });
    expect(useShellStore.getState()).toMatchObject({ theme: "light", showCrewModelNames: true });
  });
});
