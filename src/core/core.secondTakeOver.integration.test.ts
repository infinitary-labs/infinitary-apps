import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DeviceGrant } from "@shared/devices";
import { afterEach, expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { standInCore } from "../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startConnection } from "./connection/connection";
import { dialHome } from "./devices/dial";
import { writeHomeNumber } from "./devices/homeNumber";
import { JoinedHome } from "./devices/joinedHome";
import { DevicePairing } from "./devices/pairing";
import type { HomeHandOver } from "./homeMove/outgoing";
import { MOVED_AWAY_DIR, WAY_BACK_KEY } from "./homeMove/record";
import { type Core, startCore } from "./index";
import { STANDBYS_FILE } from "./standby/named";
import { hearHomeAs } from "./standby/stepDown";
import { RETURNING_RECORD, TAKE_OVER_RECORD } from "./standby/takeOver";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

const stops: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const FIRST = "6f2d6c1e-5f0a-4a53-9d0c-0d5b7f1f6a01";
const SECOND = "6f2d6c1e-5f0a-4a53-9d0c-0d5b7f1f6a02";

const listOf = (userData: string) =>
  new DevicePairing({
    dir: join(userData, "devices"),
    interfaces: () => ({}),
    onProblem: () => {},
  });

/**
 * The devices a computer holds once it took over from a copy of `from`'s
 * record, as its own takeover leaves them: the copy never holds the way
 * back's key, and the computer's own entry leaves the list.
 */
function tookOver(from: string, to: string, own: string, id: string, homeNumber: number) {
  const key = basename(WAY_BACK_KEY);
  cpSync(join(from, "devices"), join(to, "devices"), {
    recursive: true,
    filter: (path) => basename(path) !== key,
  });
  writeFileSync(
    join(to, TAKE_OVER_RECORD),
    JSON.stringify({
      version: 1,
      id,
      at: 1,
      homeNumber,
      deviceId: own,
      name: "Mac",
      stream: id,
      seq: 1,
    }),
  );
  writeHomeNumber(join(to, "devices"), homeNumber);
  const list = listOf(to);
  list.remove(own);
  list.dispose();
}

/**
 * MacBook Pro was the first mate's computer, Mac Studio took over from it, and
 * MacBook Pro takes over again while Mac Studio is away (docs/devices.md, "An
 * old home that returns"). Mac Studio runs as a whole core, and MacBook Pro
 * answers on loopback with the real connection and its real list of devices,
 * which comes from its copy of the record.
 */
it.each([
  ["kept since Mac Studio took over, which lists only its way back", "since"],
  ["kept before Mac Studio took over, which lists only the Mac it was", "before"],
] as const)(
  "a first mate that took over steps down to a computer that later took over from a copy %s",
  async (_, kept) => {
    process.env.PI_OFFLINE = "1";
    const first = scratchDir("infinitary-second-take-over-first-");
    const list = listOf(first);
    const homeKey = list.identity().pin;
    const pro = list.returningIdentity("MacBook Pro");
    const studio = list.addMovedHome("Mac Studio", "studio");
    list.dispose();
    if (!pro) throw new Error("MacBook Pro made no way back.");
    const at = `127.0.0.1:${await claimedPort()}`;

    const studioData = scratchDir("infinitary-second-take-over-studio-");
    tookOver(first, studioData, studio.deviceId, FIRST, 2);
    const grant: DeviceGrant = { at, homeKey, kind: "mac", ...studio };
    const joined = join(studioData, MOVED_AWAY_DIR, FIRST, "joined");
    mkdirSync(joined, { recursive: true });
    new JoinedHome(joined).join(grant, 1, "MacBook Pro");
    mkdirSync(dirname(join(studioData, STANDBYS_FILE)), { recursive: true });
    writeFileSync(
      join(studioData, STANDBYS_FILE),
      JSON.stringify({
        version: 1,
        standbys: [{ deviceId: pro.deviceId, copyAt: 1, addresses: [at] }],
        dropping: [],
      }),
    );
    const handOvers: (HomeHandOver | null)[] = [];
    const core: Core = await startCore(fakeHost(studioData).host, {
      onHomeMoved: (handOver) => handOvers.push(handOver),
    });
    stops.push(() => core.dispose());
    await vi.waitFor(() => expect(existsSync(join(studioData, WAY_BACK_KEY))).toBe(true), 10_000);
    const wayBack = core.services.devices.ownReturning()?.deviceId;
    expect(wayBack).not.toBe(studio.deviceId);

    const proData = scratchDir("infinitary-second-take-over-pro-");
    tookOver(kept === "since" ? studioData : first, proData, pro.deviceId, SECOND, 3);
    expect(existsSync(join(proData, RETURNING_RECORD))).toBe(true);
    const devices = listOf(proData);
    const connection = startConnection({
      ...standInCore(),
      devices,
      port: Number(at.split(":")[1]),
      name: () => "MacBook Pro",
    });
    stops.push(async () => {
      await connection.close();
      devices.dispose();
    });
    await connection.settled();

    await vi.waitFor(() => expect(handOvers).toHaveLength(1), 30_000);
    expect(handOvers[0]).toMatchObject({
      move: `took-over-${SECOND}`,
      homeNumber: 3,
      name: "MacBook Pro",
      grant: { at, deviceId: kept === "since" ? wayBack : studio.deviceId },
    });
    // It opens with a grant that MacBook Pro takes.
    const given = handOvers[0]?.grant;
    if (!given) throw new Error("Mac Studio stepped down with no grant.");
    expect(await hearHomeAs(given, (to) => dialHome(to))).toMatchObject({ homeNumber: 3 });
  },
);
