import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { CommandSearch } from "../../src/renderer/src/app/CommandSearch";
import { useShellStore } from "../../src/renderer/src/app/store";
import { useSpokenReplies } from "../../src/renderer/src/voice/spokenRuntime";

import { fakeBridge } from "./bridge";

// INA-21: the keyboard controls remain usable as playback changes.
test("open command search updates the Stop row as speech starts and ends", async () => {
  const bridge = fakeBridge({
    "inf:tasks:board": { seq: 0, at: 1_700_000_000_000, projects: [], tasks: [], links: [] },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  useShellStore.setState({
    commandSearchOpen: true,
    commandSearchWords: "stop speaking",
    commandSearchOnly: null,
  });
  useSpokenReplies.setState({ speaking: false, canReplay: false });
  try {
    flushSync(() => root.render(<CommandSearch />));
    const row = () => mount.querySelector('[data-command="spoken.stop"]');
    await expect.poll(() => row()?.textContent).toContain("No reply is playing");
    flushSync(() => useSpokenReplies.setState({ speaking: true }));
    await expect.poll(() => row()?.textContent).not.toContain("No reply is playing");
    flushSync(() => useSpokenReplies.setState({ speaking: false }));
    await expect.poll(() => row()?.textContent).toContain("No reply is playing");
    flushSync(() => useShellStore.setState({ commandSearchWords: "replay reply" }));
    const replay = () => mount.querySelector('[data-command="spoken.replay"]');
    await expect.poll(() => replay()?.getAttribute("aria-disabled")).toBe("true");
    flushSync(() => useSpokenReplies.setState({ canReplay: true }));
    await expect.poll(() => replay()?.getAttribute("aria-disabled")).toBeNull();
    flushSync(() => useSpokenReplies.setState({ canReplay: false }));
    await expect.poll(() => replay()?.getAttribute("aria-disabled")).toBe("true");
    flushSync(() => useShellStore.setState({ commandSearchWords: "stop speaking" }));
    await expect.poll(() => row()?.getAttribute("aria-disabled")).toBe("true");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(useShellStore.getState().commandSearchOpen).toBe(true);
    flushSync(() => useSpokenReplies.setState({ speaking: true }));
    await expect.poll(() => row()?.getAttribute("aria-disabled")).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(useShellStore.getState().commandSearchOpen).toBe(false);
  } finally {
    root.unmount();
    mount.remove();
    useShellStore.setState({ commandSearchOpen: false, commandSearchWords: "" });
    useSpokenReplies.setState({ speaking: false, canReplay: false });
  }
});
