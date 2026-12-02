import { type ForgesView, GITHUB_ENTERPRISE } from "@shared/forges";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { useForgeHostSignIn } from "../../src/renderer/src/settings/ForgeSection";
import { fakeBridge } from "./bridge";

const empty: ForgesView = { hosts: [], signIns: [], flow: null, ended: null };

function HostForms() {
  const forms = useForgeHostSignIn();
  return (
    <>
      {forms.chips}
      {forms.foot}
    </>
  );
}

test("an ambiguous github card waits for known hosts and never starts an unregistered sign-in", async () => {
  let resolveList!: (value: ForgesView) => void;
  const bridge = fakeBridge({
    "inf:forges:list": () =>
      new Promise<ForgesView>((resolve) => {
        resolveList = resolve;
      }),
    "inf:forges:cancel": empty,
    "inf:app:open-external": { ok: true },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  const render = (pending: string, key: number) => {
    useShellStore.setState({ pendingForgeSignIn: pending });
    root.render(<HostForms key={key} />);
  };
  try {
    render("github", 0);
    await expect.poll(() => bridge.requests("inf:forges:list").length).toBe(1);
    expect(useShellStore.getState().pendingForgeSignIn).toBe("github");
    expect(mount.querySelector("form[data-forge-key-form]")).toBeNull();
    resolveList(empty);
    await expect.poll(() => useShellStore.getState().pendingForgeSignIn).toBeNull();
    expect(mount.querySelector("form[data-forge-key-form]")).toBeNull();
    expect(bridge.requests("inf:forges:cancel")).toEqual([]);
    expect(bridge.requests("inf:forges:sign-in")).toEqual([]);
    expect(bridge.requests("inf:app:open-external")).toEqual([]);

    const known: ForgesView = {
      ...empty,
      hosts: [{ host: "github", name: "GitHub Enterprise", server: GITHUB_ENTERPRISE }],
    };
    bridge.answer("inf:forges:list", known);
    render("github", 1);
    await expect.poll(() => bridge.requests("inf:forges:list").length).toBe(2);
    await expect.poll(() => useShellStore.getState().pendingForgeSignIn).toBeNull();
    await expect
      .poll(() => mount.querySelector<HTMLInputElement>("form[data-forge-key-form] input")?.value)
      .toBe("github");
    await userEvent.click(
      [...mount.querySelectorAll("button")].find(
        (button) => button.textContent === "Make a key on github",
      ) as HTMLElement,
    );
    expect(bridge.requests("inf:app:open-external")[0]?.[0]).toBe(
      "https://github/settings/tokens/new?scopes=repo,workflow,read:org&description=Infinitary",
    );

    bridge.answer("inf:forges:list", empty);
    render("github-enterprise:github", 2);
    await expect.poll(() => bridge.requests("inf:forges:list").length).toBe(3);
    await expect.poll(() => useShellStore.getState().pendingForgeSignIn).toBeNull();
    await expect
      .poll(() => mount.querySelector<HTMLInputElement>("form[data-forge-key-form] input")?.value)
      .toBe("github");
    await userEvent.click(
      [...mount.querySelectorAll("button")].find(
        (button) => button.textContent === "Make a key on github",
      ) as HTMLElement,
    );
    expect(bridge.requests("inf:app:open-external")[1]?.[0]).toBe(
      "https://github/settings/tokens/new?scopes=repo,workflow,read:org&description=Infinitary",
    );
    expect(bridge.unanswered).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
    useShellStore.setState({ pendingForgeSignIn: null });
  }
});

test("a delayed host list preserves a known single-label GitHub Enterprise host", async () => {
  let resolveList!: (value: ForgesView) => void;
  const bridge = fakeBridge({
    "inf:forges:list": () =>
      new Promise<ForgesView>((resolve) => {
        resolveList = resolve;
      }),
    "inf:forges:cancel": empty,
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    useShellStore.setState({ pendingForgeSignIn: "github" });
    root.render(<HostForms />);
    await expect.poll(() => bridge.requests("inf:forges:list").length).toBe(1);
    expect(useShellStore.getState().pendingForgeSignIn).toBe("github");
    expect(mount.querySelector("form[data-forge-key-form]")).toBeNull();
    resolveList({
      ...empty,
      hosts: [{ host: "github", name: "GitHub Enterprise", server: GITHUB_ENTERPRISE }],
    });
    await expect
      .poll(() => mount.querySelector<HTMLInputElement>("form[data-forge-key-form] input")?.value)
      .toBe("github");
    expect(bridge.requests("inf:forges:sign-in")).toEqual([]);
    expect(bridge.unanswered).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
    useShellStore.setState({ pendingForgeSignIn: null });
  }
});
