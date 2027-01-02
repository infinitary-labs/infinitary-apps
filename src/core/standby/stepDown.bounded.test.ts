import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HomeHandOver } from "../homeMove/outgoing";
import { StepDownWatch, type WatchedCopy } from "./stepDown";

/**
 * Formal verification, bounded check. Rule: a first mate that took over steps
 * down whenever a computer that kept a copy answers as a first mate with a
 * higher number, whichever of its two identities that computer's list holds,
 * and opens there as the one it holds; one with its own number holds every act
 * and steps it down the same way once the captain keeps the other. The list
 * lets in only who it names, as the real door does
 * (`src/core/core.secondTakeOver.integration.test.ts`).
 */

const BEFORE = { deviceId: "the-mac-it-was", key: "KEY-1", cert: "CERT-1" };
const WAY_BACK = { deviceId: "its-way-back", key: "KEY-2", cert: "CERT-2" };
const HAS = [[BEFORE, WAY_BACK], [WAY_BACK], [BEFORE]];

const OWN_NUMBER = 3;
type There = { lists: string | null; number: number } | "in reach" | "silent";
const THERE: There[] = [
  "in reach",
  "silent",
  ...[null, BEFORE.deviceId, WAY_BACK.deviceId].flatMap((lists) =>
    [OWN_NUMBER - 1, OWN_NUMBER, OWN_NUMBER + 1].map((number) => ({ lists, number })),
  ),
];

/** Every answer given is a settled promise, so a look has ended by the next turn of the loop. */
const looked = () => new Promise((resolve) => setImmediate(resolve));

it("steps down to a higher number, or to its own number once kept, as the identity the list there holds", async () => {
  const userData = scratchDir("infinitary-step-down-bounded-");
  let asked = 0;
  for (const has of HAS)
    for (const first of THERE)
      for (const second of THERE)
        for (const told of [false, true]) {
          const there = new Map<string, There>([
            ["10.0.0.1:4800", first],
            ["10.0.0.2:4800", second],
          ]);
          const copies = [...there].map(
            ([at, each]): WatchedCopy => ({
              deviceId: `copy-${at}`,
              name: at,
              addresses: [at],
              copyAt: null,
              inReach: each === "in reach",
            }),
          );
          const steppedDown: HomeHandOver[] = [];
          const watch = new StepDownWatch({
            returning: () => has,
            homeKey: () => "HOME-PIN",
            homeNumber: () => OWN_NUMBER,
            takeOver: () => "take-here",
            copies: () => copies,
            onReach: () => () => {},
            hear: async (grant) => {
              const each = there.get(grant.at);
              if (typeof each !== "object" || each.lists !== grant.deviceId) return null;
              return { homeNumber: each.number, takeOver: `take-${grant.at}`, name: grant.at };
            },
            neverSent: () => [],
            userData,
            stepDown: (handOver) => steppedDown.push(handOver),
            twoHomes: () => {},
            log: () => {},
            lookMs: [60_000],
          });
          // The homes that let this one in, by where each answers and who its list holds.
          const open = [...there].flatMap(([at, each]) =>
            typeof each === "object" && has.some((one) => one.deviceId === each.lists)
              ? [{ at, as: each.lists, number: each.number }]
              : [],
          );
          // A window may tell it of a home with its own number before it hears that home itself.
          const same = open.filter((each) => each.number === OWN_NUMBER);
          if (told && same[0])
            watch.reported({
              name: same[0].at,
              homeNumber: OWN_NUMBER,
              takeOver: `take-${same[0].at}`,
              addresses: [same[0].at],
            });
          watch.start();
          await looked();

          const says = JSON.stringify({ has: has.map((each) => each.deviceId), first, second });
          const higher = open.find((each) => each.number > OWN_NUMBER);
          const to = () => steppedDown.map(({ grant }) => [grant.at, grant.deviceId]);
          expect([says, to()]).toEqual([says, higher ? [[higher.at, higher.as]] : []]);
          if (!higher) {
            const other = watch.twoHomes();
            expect([says, other !== null]).toEqual([says, same.length > 0]);
            if (other) {
              const held = same.find((each) => `copy-${each.at}` === other.deviceId);
              expect([says, watch.keep(other.deviceId, () => {})]).toEqual([says, true]);
              expect([says, to()]).toEqual([says, [[held?.at, held?.as]]]);
            }
          }
          watch.dispose();
          asked += 1;
        }
  expect(asked).toBe(HAS.length * THERE.length ** 2 * 2);
});
