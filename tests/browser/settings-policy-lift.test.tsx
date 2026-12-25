import type { InvokeChannel, InvokeResponse } from "@shared/ipc";
import { type ManagedPolicy, NO_POLICY } from "@shared/managedPolicy";
import type { PersonalSkillView } from "@shared/personalSkills";
import type { ThisMac } from "@shared/thisMac";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { afterNextFrame, held } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Once an organization's policy lifts, Settings > Intelligence shows the
 * saved Global instructions and skills switch and every skill listed under it,
 * in whatever order the opening tab hears of it, and also when the window's
 * link was down as it lifted (INF-17793; docs/managed-policy.md, "In
 * Settings"). While a policy holds, the home reads the switch as off, or
 * leaves plugin skills out of the list. Electron keeps no order between an
 * answer and a push (docs/connection.md, "Pacing and liveness"), and a push
 * missed in a drop never comes (docs/view.md, "A drop").
 */

const holding = (key: "disablePersonalResources" | "disableClaudePluginSkills"): ManagedPolicy => ({
  sources: [
    {
      kind: "file",
      location: "/Library/Application Support/Infinitary/managed-policy.json",
      state: "read",
      values: { [key]: true },
      unknownKeys: [],
      unknownValues: [],
    },
  ],
  effective: { ...NO_POLICY, [key]: true },
});
const LIFTED: ManagedPolicy = { sources: [], effective: { ...NO_POLICY } };

/** The row with its switch usable and on, and no organization's value in its place. */
const SAVED_ON = { locked: false, checked: "true", disabled: false };

const FOLDER_SKILL: PersonalSkillView = { name: "meeting-notes", offered: true };
const PLUGIN_SKILL: PersonalSkillView = {
  name: "review",
  plugin: "review@team-tools",
  pluginName: "review",
  offered: false,
};

/** A saved value the home answers by the policy, and what the tab shows of it under the policy and after it. */
type SavedValue<C extends InvokeChannel> = {
  policy: ManagedPolicy;
  channel: C;
  answer: (lifted: boolean) => InvokeResponse<C>;
  shown: () => unknown;
  locked: unknown;
  saved: unknown;
};

type Heard = "policy" | "value" | "push";
const ARRIVALS: Heard[][] = [
  ["policy", "value", "push"],
  ["policy", "push", "value"],
  ["value", "policy", "push"],
  ["value", "push", "policy"],
  ["push", "policy", "value"],
  ["push", "value", "policy"],
];
const EITHER = [false, true];

/** Every arrival order, each answer read before or after the lift, with or without a drawing between arrivals. */
const ORDERS = ARRIVALS.flatMap((arrivals) =>
  EITHER.flatMap((policyReadAfter) =>
    EITHER.flatMap((valueReadAfter) =>
      EITHER.map((drawn) => ({ arrivals, policyReadAfter, valueReadAfter, drawn })),
    ),
  ),
);

test("the saved switch and its skills come back once a policy lifts, however the window hears of it", async () => {
  expect(ORDERS).toHaveLength(48);
  const bridge = fakeBridge(freshHome());
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));

  await expect.element(page.getByRole("tab", { name: "Intelligence", exact: true })).toBeVisible();
  const tab = (name: string) =>
    page.getByRole("tab", { name, exact: true }).element() as HTMLButtonElement;
  const row = () => document.querySelector('[data-setting="personal-resources"]');
  // The window hears a return only when this count rises (docs/view.md, "A drop").
  let linkBack = 0;

  async function comesBack<C extends InvokeChannel>(value: SavedValue<C>): Promise<void> {
    const { policy, channel, answer, shown, locked, saved } = value;
    let lifted = false;
    let opening = false;
    let policyReads: ReturnType<typeof held<ManagedPolicy>>[] = [];
    let valueReads: ReturnType<typeof held<InvokeResponse<C>>>[] = [];
    const hold = <T,>(reads: ReturnType<typeof held<T>>[]) => {
      const read = held<T>();
      reads.push(read);
      return read.promise;
    };
    bridge.answer("inf:policy:get", () => (opening ? hold(policyReads) : lifted ? LIFTED : policy));
    bridge.answer(channel, () => (opening ? hold(valueReads) : answer(lifted)));

    for (const { arrivals, policyReadAfter, valueReadAfter, drawn } of ORDERS) {
      tab("General").click();
      await expect.poll(row, { interval: 5 }).toBeNull();
      lifted = false;
      policyReads = [];
      valueReads = [];
      opening = true;
      tab("Intelligence").click();
      await expect
        .poll(() => policyReads.length > 0 && valueReads.length > 0, { interval: 5 })
        .toBe(true);
      opening = false;

      for (const heard of arrivals) {
        if (heard === "policy") {
          if (policyReadAfter) lifted = true;
          for (const read of policyReads) read.resolve(policyReadAfter ? LIFTED : policy);
        } else if (heard === "value") {
          if (valueReadAfter) lifted = true;
          for (const read of valueReads) read.resolve(answer(valueReadAfter));
        } else {
          lifted = true;
          bridge.push("inf:policy", LIFTED);
        }
        // An answer reaches the tab over a few promise turns, a drawing only over a frame.
        if (drawn) await afterNextFrame();
        else for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      }
      await afterNextFrame();
      const order = `${channel}: ${arrivals.join(", ")}; policy read ${policyReadAfter ? "after" : "before"} the lift, value read ${valueReadAfter ? "after" : "before"}; ${drawn ? "drawn between" : "in one drawing"}`;
      await expect.poll(shown, { interval: 5, message: order }).toEqual(saved);
      // Nothing still on its way takes it back.
      await afterNextFrame();
      expect(shown(), order).toEqual(saved);
    }

    // A lift no push told of shows once the link comes back, with the
    // tab left open: whether or not the welcome says what was missed is gone.
    const back: ThisMac[] = [
      { role: "home", left: null, linkBack: ++linkBack },
      { role: "home", left: null, linkBack: ++linkBack, caughtUp: 1 },
    ];
    for (const welcome of back) {
      lifted = false;
      bridge.push("inf:policy", policy);
      await expect.poll(shown).toEqual(locked);
      lifted = true;
      await afterNextFrame();
      expect(shown()).toEqual(locked);
      bridge.push("inf:devices:this-mac", welcome);
      await expect
        .poll(shown, { message: `${channel}: ${JSON.stringify(welcome)}` })
        .toEqual(saved);
    }
  }

  // The home's own rules (src/core/settingsChannels.ts), with the switch saved on.
  // Section: the switch, which reads off under its lock.
  await comesBack({
    policy: holding("disablePersonalResources"),
    channel: "inf:settings:personal-resources:get",
    answer: (lifted) => lifted,
    shown: () => {
      const toggle = row()?.querySelector<HTMLButtonElement>('[role="switch"]');
      return {
        locked: row()?.querySelector("[data-policy-locked-value]") != null,
        checked: toggle?.getAttribute("aria-checked") ?? null,
        disabled: toggle?.disabled ?? null,
      };
    },
    locked: { locked: true, checked: null, disabled: null },
    saved: SAVED_ON,
  });

  // Section: the skills under it, whose plugin skills are left out under theirs.
  bridge.answer("inf:settings:personal-resources:get", true);
  await comesBack({
    policy: holding("disableClaudePluginSkills"),
    channel: "inf:settings:personal-skills:get",
    answer: (lifted) => (lifted ? [FOLDER_SKILL, PLUGIN_SKILL] : [FOLDER_SKILL]),
    shown: () =>
      [...(row()?.querySelectorAll<HTMLElement>("[data-personal-skill]") ?? [])].map((skill) => [
        skill.dataset.personalSkill,
        skill.dataset.offered,
      ]),
    locked: [["meeting-notes", "true"]],
    saved: [
      ["meeting-notes", "true"],
      ["review@team-tools/review", "false"],
    ],
  });
});
