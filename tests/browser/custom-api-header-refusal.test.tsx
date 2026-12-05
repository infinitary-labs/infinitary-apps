import type { CustomApiConnectResult, CustomApiView } from "@shared/customApi";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { CustomApiForm } from "../../src/renderer/src/accounts/CustomApiForm";
import { fakeBridge } from "./bridge";
import { button, shown } from "./devicesTab";

// INA-5: a connection whose only credential is a valued secret request header
// read the server's 401 as "This server needs a key." at the key field, telling
// a person who just filled the credential header that no key was sent. The
// refusal is now the header's, at the headers' rows; a keyed connection keeps
// the key's refusal and place (docs/custom-api.md, "Extra request headers").

const REFUSED: CustomApiConnectResult = { failure: { category: "key-rejected", stage: "list" } };
const ADDRESS = "https://gateway.example.test/operator/path";

/** The input or select a label with these words points at. */
function labeled(within: Element, words: string): HTMLElement {
  const label = [...within.querySelectorAll<HTMLLabelElement>("label")].find((entry) =>
    (entry.textContent ?? "").includes(words),
  );
  if (!label?.htmlFor) throw new Error(`No field for ${words}`);
  const field = within.querySelector<HTMLElement>(`#${CSS.escape(label.htmlFor)}`);
  if (!field) throw new Error(`No input for ${words}`);
  return field;
}

function modelIds(within: Element): HTMLInputElement[] {
  return [...within.querySelectorAll<HTMLInputElement>('input[aria-label="Model ID"]')];
}

function keyField(within: Element): HTMLInputElement {
  const found = within.querySelector<HTMLInputElement>(
    'input[placeholder="Leave empty if the server needs none"]',
  );
  if (!found) throw new Error("No key field");
  return found;
}

async function addModel(within: Element) {
  await userEvent.click(button(within, "+ Add by hand"));
  const ids = modelIds(within);
  await userEvent.fill(ids[ids.length - 1] as HTMLInputElement, "operator-model");
  await userEvent.fill(
    within.querySelector('input[aria-label="Context tokens for operator-model"]') as Element,
    "200000",
  );
  await userEvent.fill(
    within.querySelector('input[aria-label="Output tokens for operator-model"]') as Element,
    "4096",
  );
}

async function openHeaders(within: Element) {
  const summary = [...within.querySelectorAll<HTMLElement>("summary")].find(
    (entry) => entry.textContent === "Extra request headers",
  );
  if (!summary) throw new Error("No headers section");
  await userEvent.click(summary);
}

async function addSecretHeader(within: Element, name: string, value: string) {
  await openHeaders(within);
  await userEvent.click(button(within, "Add header"));
  await userEvent.fill(labeled(within, "Header name"), name);
  await userEvent.fill(labeled(within, "Header value"), value);
}

/** Mounts the form against a home that answers the reach with a 401, and drives Save. */
async function saving(
  answers: Record<string, unknown>,
  render: (root: ReturnType<typeof createRoot>) => void,
): Promise<{ mount: HTMLDivElement; cleanup: () => void }> {
  const bridge = fakeBridge({
    "inf:accounts:custom:profiles": [],
    "inf:accounts:custom:address": { destination: ADDRESS, network: "public" },
    "inf:accounts:custom:connect": REFUSED,
    ...answers,
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  render(root);
  await shown(".fm-custom-body");
  return {
    mount,
    cleanup: () => {
      root.unmount();
      mount.remove();
    },
  };
}

const headerRefusal = (within: Element) =>
  within.querySelector('[data-custom-error="headers"]')?.textContent;
const keyRefusal = (within: Element) => within.querySelector('[data-custom-error="key"]');

test("a 401 on a secret-header credential names the header at the headers, not the key field", async () => {
  const { mount, cleanup } = await saving({}, (root) =>
    root.render(<CustomApiForm onClose={() => root.render(null)} />),
  );
  try {
    await userEvent.fill(labeled(mount, "Name"), "Stub server");
    await userEvent.fill(labeled(mount, "Address"), ADDRESS);
    await addModel(mount);
    await addSecretHeader(mount, "X-Stub-Credential", "synthetic-wrong-token");
    // Collapsed before Save, as a person leaves a section they have finished.
    await openHeaders(mount);
    const section = mount.querySelector<HTMLDetailsElement>("details.fm-custom-headers");
    expect(section?.open).toBe(false);

    await userEvent.click(button(mount, "Save"));
    await expect.poll(() => headerRefusal(mount)).toBe("The server refused this header.");
    // The marked rows are shown, never left inside the closed section.
    expect(section?.open).toBe(true);
    expect(keyRefusal(mount)).toBeNull();
    // The summary says the marked field is the one to fix.
    await expect
      .poll(() => mount.querySelector("[data-custom-summary]")?.textContent)
      .not.toBeNull();
  } finally {
    cleanup();
  }
});

test("a keyed connection keeps its 401 at the key field with the key's words", async () => {
  const { mount, cleanup } = await saving({}, (root) =>
    root.render(<CustomApiForm onClose={() => root.render(null)} />),
  );
  try {
    await userEvent.fill(labeled(mount, "Name"), "Stub server");
    await userEvent.fill(labeled(mount, "Address"), ADDRESS);
    await addModel(mount);
    await userEvent.fill(keyField(mount), "synthetic-wrong-key");

    await userEvent.click(button(mount, "Save"));
    await expect
      .poll(() => mount.querySelector('[data-custom-error="key"]')?.textContent)
      .toBe("The server refused this key.");
    expect(mount.querySelector('[data-custom-error="headers"]')).toBeNull();
  } finally {
    cleanup();
  }
});

test("a connection with no credential at all still reads the 401 as a key needed", async () => {
  const { mount, cleanup } = await saving({}, (root) =>
    root.render(<CustomApiForm onClose={() => root.render(null)} />),
  );
  try {
    await userEvent.fill(labeled(mount, "Name"), "Stub server");
    await userEvent.fill(labeled(mount, "Address"), ADDRESS);
    await addModel(mount);

    await userEvent.click(button(mount, "Save"));
    await expect
      .poll(() => mount.querySelector('[data-custom-error="key"]')?.textContent)
      .toBe("This server needs a key.");
    expect(mount.querySelector('[data-custom-error="headers"]')).toBeNull();
  } finally {
    cleanup();
  }
});

/** A saved connection whose credential is one kept secret header value, edited at the same address. */
const KEPT: CustomApiView = {
  accountId: "stub-header-connection",
  label: "Stub server",
  baseUrl: ADDRESS,
  mode: "public",
  protocol: "openai-completions",
  keyPresent: false,
  noKey: true,
  headers: [{ name: "X-Stub-Credential", secret: true }],
  enabled: true,
  allowStorageDefault: false,
  certificates: [],
  models: [
    { id: "operator-model", context: 200000, output: 4096, checked: true, state: "checked" },
  ],
};

test("a kept secret header value is the credential too: its 401 names the header", async () => {
  const { mount, cleanup } = await saving({}, (root) =>
    root.render(<CustomApiForm original={KEPT} onClose={() => root.render(null)} />),
  );
  try {
    // The kept value is never shown; the field stands empty with its placeholder.
    const value = labeled(mount, "Header value") as HTMLInputElement;
    expect(value.value).toBe("");
    expect(value.placeholder).toBe("Saved value kept; type to replace it");

    await userEvent.click(button(mount, "Save"));
    await expect.poll(() => headerRefusal(mount)).toBe("The server refused this header.");
    expect(keyRefusal(mount)).toBeNull();
  } finally {
    cleanup();
  }
});
