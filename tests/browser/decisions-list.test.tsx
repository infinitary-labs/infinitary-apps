import { DEFAULT_DECISIONS, type DecisionsSetRequest, type DecisionsView } from "@shared/decisions";
import { speakLanguage } from "@shared/i18n/load";
import * as m from "@shared/i18n/messages.generated";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { DecisionsGroup } from "../../src/renderer/src/settings/DecisionsGroup";
import { ModelsSection } from "../../src/renderer/src/settings/ModelsSection";
import { DECISION_USES_WORDS } from "../../src/renderer/src/settings/modelsWords";
import { type FakeBridge, fakeBridge } from "./bridge";
import { button, shown } from "./devicesTab";
import { freshHome } from "./freshHome";

/**
 * INF-16365, from the captain's words: "audit our decision model selection
 * flow to see if there are similar problems as well" - the live voice list
 * hid every provider not signed in. With a Codex subscription alone,
 * Decisions lists every choice in the open, each locked one saying what it
 * needs with one step to it (docs/decision-models.md, "Every provider in
 * the list").
 */

const native = (id: "jev" | "gemini", name: string, vendor: string, keyStored = false) => ({
  id,
  name,
  vendor,
  keysUrl: "https://example.test/keys",
  state: keyStored ? ("off" as const) : ("absent" as const),
  keyStored,
  consented: false,
  last: null,
});

const CODEX_ONLY: DecisionsView = {
  settings: DEFAULT_DECISIONS,
  stateVersion: 1,
  providers: [],
  catalog: [
    { provider: "openrouter", state: "locked", reason: "no-account", models: 48 },
    { provider: "opencode-go", state: "locked", reason: "no-account", models: 3 },
  ],
  natives: [native("jev", "Jev", "TypeSafe"), native("gemini", "Gemini Decision 1", "Google")],
};

let bridge: FakeBridge;
let mount: HTMLDivElement;
let root: Root;
let writes: DecisionsSetRequest[];
let keys: [string, string][];
let keySaved: boolean;

function draw(view: DecisionsView, props: { error?: string | null; saving?: boolean } = {}) {
  flushSync(() =>
    root.render(
      <DecisionsGroup
        decisions={view}
        slots={{ models: [], byName: [] }}
        {...props}
        onSetDecisions={(next) => {
          writes.push(next);
        }}
        onSetDecisionKey={async (id, key) => {
          keys.push([id, key]);
          return keySaved;
        }}
        onRemoveDecisionKey={() => {}}
        onSetDecisionUse={() => {}}
      />,
    ),
  );
}

beforeEach(() => {
  bridge = fakeBridge(freshHome());
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  writes = [];
  keys = [];
  keySaved = true;
  useShellStore.setState({ accountArrival: null });
});
afterEach(() => {
  root.unmount();
  mount.remove();
});

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";

test("a Codex subscription alone lists every decision choice, each locked one with what it needs and one step", async () => {
  draw(CODEX_ONLY);
  await shown("[data-decisions-list]");
  expect(
    [...document.querySelectorAll<HTMLElement>("[data-decision-choice]")].map(
      (row) => row.dataset.decisionChoice,
    ),
  ).toEqual(["auto", "specific"]);
  expect(
    [...document.querySelectorAll<HTMLElement>("[data-decision-provider]")].map((section) => [
      section.dataset.decisionProvider,
      section.dataset.state ?? "native",
    ]),
  ).toEqual([
    ["jev", "native"],
    ["gemini", "native"],
    ["openrouter", "locked"],
    ["opencode-go", "locked"],
  ]);
  expect(
    [...document.querySelectorAll<HTMLElement>("[data-decision-unlock]")].map((button) => [
      button.dataset.decisionUnlock,
      button.textContent,
    ]),
  ).toEqual([
    ["jev", m.settingsDecisionsAddKey({ vendor: "TypeSafe" })],
    ["gemini", m.settingsDecisionsAddKey({ vendor: "Google" })],
    ["openrouter", m.settingsDecisionsConnect({ provider: "OpenRouter" })],
    ["opencode-go", m.settingsDecisionsConnect({ provider: "OpenCode Go" })],
  ]);
  const openrouter = text('[data-decision-provider="openrouter"]');
  expect(openrouter).toContain(m.settingsDecisionsModelCount({ count: 48 }));
  // What each needs is its step's own description, shown on rest (INF-17677, candidate 23).
  const needOf = (id: string) =>
    document.querySelector(`[data-decision-unlock="${id}"]`)?.getAttribute("aria-description");
  expect(needOf("openrouter")).toBe(m.settingsDecisionsNeedSignIn({ provider: "OpenRouter" }));
  expect(text('[data-decision-provider="opencode-go"]')).toContain(
    m.settingsDecisionsModelCount({ count: 3 }),
  );
  expect(needOf("jev")).toBe(m.settingsDecisionsNeedKey({ vendor: "TypeSafe" }));
  // Nothing locked can be picked: only Auto and A specific model are radios.
  expect(
    [...document.querySelectorAll('[role="radio"]')].map((radio) =>
      radio.getAttribute("aria-checked"),
    ),
  ).toEqual(["true", "false"]);
});

test("Connect opens Add account for its provider in Intelligence", async () => {
  draw(CODEX_ONLY);
  (await shown('[data-decision-unlock="openrouter"]')).click();
  expect(useShellStore.getState().accountArrival).toMatchObject({ providerId: "openrouter" });
});

test("every row and step is reached and pressed from the keyboard, in the order it is drawn", async () => {
  draw(CODEX_ONLY);
  const auto = (await shown('[data-decision-choice="auto"]')) as HTMLElement;
  auto.focus();
  const order: string[] = [];
  for (let step = 0; step < 6; step += 1) {
    const at = document.activeElement as HTMLElement | null;
    order.push(at?.dataset.decisionChoice ?? at?.dataset.decisionUnlock ?? at?.tagName ?? "");
    await userEvent.tab();
  }
  expect(order).toEqual(["auto", "specific", "jev", "gemini", "openrouter", "opencode-go"]);
  (document.querySelector('[data-decision-unlock="opencode-go"]') as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(useShellStore.getState().accountArrival).toMatchObject({ providerId: "opencode-go" });
});

// INF-12346: a choice saved without its approval, as a configuration command can save it.
test("a saved choice that does not answer yet says so, who answers instead and until when", async () => {
  draw({
    ...CODEX_ONLY,
    settings: { ...DEFAULT_DECISIONS, answerer: { kind: "native", id: "jev" } },
    natives: [
      native("jev", "Jev", "TypeSafe", true),
      native("gemini", "Gemini Decision 1", "Google"),
    ],
  });
  await shown("[data-decisions-list]");
  expect(text('[data-slot-group="decisions"]')).toContain(
    m.settingsDecisionsWaitsApproval({ model: "Jev" }),
  );
  expect(text('[data-slot-group="decisions"]')).not.toContain(m.settingsDecisionsAuto());
  (await shown('[data-decision-choice="native-jev"]')).click();
  await shown('[role="dialog"]');
  expect(writes).toEqual([]);
});

// INF-10279: the key dialog holds until the save answers and says a refusal in place.
test("the key dialog stays open with the refusal until the key is kept, and only then picks the model", async () => {
  keySaved = false;
  draw(CODEX_ONLY);
  (await shown('[data-decision-unlock="jev"]')).click();
  const field = (await shown('[role="dialog"] input[type="password"]')) as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(field, "made-up-jev-key");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const act = () => button(document.body, DECISION_USES_WORDS.turnOn);
  await expect.poll(() => act().disabled).toBe(false);
  act().click();
  await expect
    .poll(() => text("[data-decision-key-problem]"))
    .toBe(m.settingsDecisionsKeyNotKept());
  expect(field.isConnected).toBe(true);
  expect(writes).toEqual([]);

  keySaved = true;
  act().click();
  await expect.poll(() => field.isConnected).toBe(false);
  expect(keys).toEqual([
    ["jev", "made-up-jev-key"],
    ["jev", "made-up-jev-key"],
  ]);
  expect(writes.map((next) => next.answerer)).toEqual([{ kind: "native", id: "jev" }]);
});

test("a refused decisions write is said inside the group", async () => {
  draw(CODEX_ONLY, { error: "The first mate's computer refused the change." });
  await shown("[data-decisions-list]");
  expect(text('[data-slot-group="decisions"]')).toContain(
    "The first mate's computer refused the change.",
  );
});

/**
 * INF-16350's approved plan: "The Gemini keys for Decisions and Live voice stay two keys, because
 * each is spent only through its own broker in Secrets. Google's row says so when the other is
 * kept." Drawn through the Models board, which hears Live voice's key from Live voice's own view.
 */
test.each([
  ["kept", [m.settingsDecisionsLiveVoiceKeyApart()]],
  ["rejected", [m.settingsDecisionsLiveVoiceKeyApart()]],
  ["none", []],
] as const)(
  "with Live voice's Gemini key %s, Gemini Decision 1's locked row says so",
  async (geminiKey, said) => {
    useShellStore.setState({ callsShown: true });
    bridge.answer("inf:settings:live-voice", {
      pick: null,
      state: "none",
      models: [],
      geminiKey,
      approvals: {},
      approvalVersion: 1,
      sources: [],
    });
    flushSync(() =>
      root.render(
        <ModelsSection
          saving={false}
          slots={{
            models: [
              {
                provider: "openai-codex",
                providerLabel: "Codex",
                id: "gpt-5.6-sol",
                label: "GPT 5.6 Sol",
                slots: ["high"],
              },
            ],
            byName: [],
            usingDefaults: false,
          }}
          routing={{ dynamicRouting: true, pins: [] }}
          decisions={CODEX_ONLY}
          open={true}
          onToggle={() => {}}
          accountsKey=""
          focusAccountId={null}
          onFocused={() => {}}
          onSaveRouting={() => {}}
          onSetSlotMembership={() => Promise.resolve(true)}
          onResetSlots={() => {}}
          onSetDecisions={() => {}}
          onSetDecisionKey={() => Promise.resolve(true)}
          onRemoveDecisionKey={() => {}}
          onSetDecisionUse={() => {}}
        />,
      ),
    );
    await shown("[data-live-voice-list]");
    const apart = m.settingsDecisionsLiveVoiceKeyApart();
    const says = (provider: string) =>
      text(`[data-decision-provider="${provider}"]`).includes(apart) ? [apart] : [];
    await expect.poll(() => says("gemini")).toEqual(said);
    expect(says("jev")).toEqual([]);
  },
);

// Intent: issue #2313 (opt-in Gemini Decision 2) - show both named Google models
// under one key and one key menu on a current home, support keyboard switching
// 1 -> 2 -> 1, and hide Decision 2 on an older home that sends no geminiModel.
test("Google shows both Gemini Decision versions with keyboard switching 1 -> 2 -> 1 on a current home", async () => {
  draw({ ...CODEX_ONLY, geminiModel: "gemini-decision-1" });
  await shown("[data-decisions-list]");
  expect(text('[data-decision-provider="gemini"]')).toContain(
    "Gemini Decision 1\u2003Gemini Decision 2",
  );

  // Older home without geminiModel never offers Decision 2.
  draw({
    ...CODEX_ONLY,
    natives: [
      native("jev", "Jev", "TypeSafe"),
      { ...native("gemini", "Gemini Decision 1", "Google", true), state: "ready", consented: true },
    ],
  });
  await shown('[data-decision-choice="native-gemini"]');
  expect(document.querySelector('[data-decision-choice="native-gemini-decision-2"]')).toBeNull();

  // Current home with key kept shows both radios and one key menu, reachable by keyboard.
  const readyView: DecisionsView = {
    ...CODEX_ONLY,
    geminiModel: "gemini-decision-1",
    settings: {
      ...DEFAULT_DECISIONS,
      answerer: { kind: "native", id: "gemini" },
      egress: { gemini: { enabled: true, consentedVersion: 2 } },
    },
    natives: [
      native("jev", "Jev", "TypeSafe"),
      { ...native("gemini", "Gemini Decision 1", "Google", true), state: "ready", consented: true },
    ],
  };
  draw(readyView);
  const d1 = (await shown('[data-decision-choice="native-gemini-decision-1"]')) as HTMLElement;
  const d2 = (await shown('[data-decision-choice="native-gemini-decision-2"]')) as HTMLElement;
  expect(d1.getAttribute("aria-checked")).toBe("true");
  expect(d2.getAttribute("aria-checked")).toBe("false");

  d2.focus();
  await userEvent.keyboard("{Enter}");
  expect(writes[writes.length - 1]).toMatchObject({
    answerer: { kind: "native", id: "gemini" },
    geminiModel: "gemini-decision-2",
  });

  draw({ ...readyView, geminiModel: "gemini-decision-2" });
  expect(d2.getAttribute("aria-checked")).toBe("true");
  d1.focus();
  await userEvent.keyboard("{Enter}");
  expect(writes[writes.length - 1]).toMatchObject({
    answerer: { kind: "native", id: "gemini" },
    geminiModel: "gemini-decision-1",
  });

  // Google's shared key menu labels Replace and Remove with the shared Google Decisions scope.
  const menuButton = document.querySelector<HTMLButtonElement>(
    `[data-decision-provider="gemini"] [aria-label="${m.settingsDecisionsKeyActions({ vendor: "Google" })}"]`,
  );
  menuButton?.click();
  await shown('[role="menuitem"]');
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
  ).toEqual([
    m.settingsDecisionsReplaceKey({ model: "Google Decisions" }),
    m.settingsDecisionsRemove({ model: "Google Decisions" }),
  ]);
});

// The menu and the approval describe the same key; the answering model still has its own name.
test.each([
  ["en", true, "Google Decisions"],
  ["de", true, "Google-Entscheidungen"],
  ["en", false, "Gemini Decision 1"],
  ["de", false, "Gemini Decision 1"],
] as const)(
  "the %s approval names the remove target on a version-aware home: %s",
  async (language, current, target) => {
    await speakLanguage(language);
    try {
      const model = current ? "Gemini Decision 2" : "Gemini Decision 1";
      draw({
        ...CODEX_ONLY,
        ...(current ? { geminiModel: "gemini-decision-2" as const } : {}),
        natives: [native("gemini", model, "Google", true)],
      });
      (
        await shown(
          `[data-decision-provider="gemini"] [aria-label="${m.settingsDecisionsKeyActions({ vendor: "Google" })}"]`,
        )
      ).click();
      const replace = await shown('[role="menuitem"]');
      expect(
        [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
      ).toEqual([
        m.settingsDecisionsReplaceKey({ model: target }),
        m.settingsDecisionsRemove({ model: target }),
      ]);
      replace.click();
      const dialog = await shown('[role="dialog"]');
      expect(dialog.textContent).toContain(m.settingsDecisionsGoogleChoice({ model: target }));
      expect(dialog.textContent).toContain(model);
    } finally {
      await speakLanguage("en");
    }
  },
);
