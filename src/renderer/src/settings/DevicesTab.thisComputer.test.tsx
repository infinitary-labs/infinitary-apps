import type { DeviceView } from "@shared/devices";
import { inLanguage } from "@shared/i18n/current";
import { isPseudoLanguage } from "@shared/i18n/languages";
import { TRANSLATIONS } from "@shared/i18n/messages.generated";
import { NEARBY_OFF } from "@shared/nearbyMacs";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DevicesTabView } from "./DevicesTab";
import type { DevicesTabViewProps } from "./devicesState";

/**
 * The bug this holds fixed: Settings, Devices called the first mate's own
 * computer "This computer" in English on its map tile, its row and the
 * sentences that name it, whatever language the window spoke.
 */

const NOW = new Date(2026, 9, 3, 15, 20, 0).getTime();
const MINI: DeviceView = {
  id: "mini",
  kind: "work",
  name: "Mac mini",
  pairedAt: NOW - 86_400_000,
  user: "sam",
  onThisMac: false,
  inReach: false,
  seenAt: NOW - 3_600_000,
  tasks: 0,
  carriesOn: 2,
  runs: ["website"],
};
const noop = () => {};

function drawn(language: string, overrides: Partial<DevicesTabViewProps> = {}): string {
  return inLanguage(language, () =>
    renderToStaticMarkup(
      <DevicesTabView
        selection={null}
        devices={[MINI]}
        addresses={{
          addresses: [{ address: "192.168.1.20", network: "local" }],
          chosen: null,
          current: "192.168.1.20",
          added: [{ address: "home.example.com:47623", by: "air", byName: "Air", at: NOW }],
        }}
        signIns={[]}
        panel={null}
        now={NOW}
        removing={null}
        changing={null}
        moving={[]}
        askingAddress={false}
        nearby={NEARBY_OFF}
        confirming={null}
        passwording={null}
        addressDraft=""
        portDraft=""
        addressRefusal={null}
        onAddressDraft={noop}
        onPortDraft={noop}
        leaving={null}
        adding={[]}
        updating={[]}
        busy={null}
        problem={null}
        onAddMac={noop}
        onCancelAddress={noop}
        onAddAt={noop}
        onConfirm={noop}
        onCancelConfirm={noop}
        onPassword={noop}
        onCancelPassword={noop}
        onLeaveAndAdd={noop}
        onCancelLeave={noop}
        onMake={noop}
        onPhoneStep={noop}
        onStop={noop}
        onDone={noop}
        onAskRemove={noop}
        onUpdate={noop}
        onRemove={noop}
        onKeep={noop}
        onTryAgain={noop}
        onFixWork={noop}
        onAskChangeAddress={noop}
        onChangeAddress={noop}
        onCopyWay={noop}
        {...overrides}
      />,
    ),
  );
}

/** The tab at rest, asking where a computer's tasks continue, asked to continue them here, and moving them here. */
function everyState(language: string): string[] {
  return [
    drawn(language),
    drawn(language, { carrying: { row: "mini", from: "mini" } }),
    drawn(language, { carrying: { row: "mini", from: "mini", to: RUNS_ON_THIS_MAC } }),
    drawn(language, {
      selection: "mini",
      devices: [{ ...MINI, carrying: RUNS_ON_THIS_MAC }],
    }),
  ];
}

it("says this computer in French on the tile, the row and each sentence that names it", () => {
  const [home, choosing, asked, moving] = everyState("fr");
  expect(home).toMatch(/class="fm-topology-name"[^>]*>Cet ordinateur</);
  expect(home).toMatch(/class="fm-devices-name"[^>]*>Cet ordinateur</);
  expect(home).toContain('aria-label="Cet ordinateur peut prendre du travail"');
  expect(home).toContain("après les adresses de cet ordinateur, qui n’écoute pas");
  expect(choosing).toContain("Cet ordinateur");
  expect(asked).toContain("Ses 2 tâches continuent sur cet ordinateur,");
  expect(asked).toContain("ses projets tournent sur cet ordinateur.");
  expect(moving).toContain("Déplacement de ses tâches vers cet ordinateur…");
});

it("leaves no English this computer on the tab in any other language", () => {
  const english = /[^<>]*this computer[^<>]*/gi;
  expect(everyState("en").every((markup) => markup.match(english))).toBe(true);
  // A pseudo-language is English on purpose, turned right to left or marked.
  const shipped = Object.keys(TRANSLATIONS).filter((language) => !isPseudoLanguage(language));
  const left = shipped.flatMap((language) =>
    everyState(language).flatMap((markup) =>
      [...markup.matchAll(english)].map((found) => `${language}: ${found[0]}`),
    ),
  );
  expect(left).toEqual([]);
});
