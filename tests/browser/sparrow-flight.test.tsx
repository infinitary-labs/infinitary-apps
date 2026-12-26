import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { layer, perchesOnChrome, ready, waitFor } from "./sparrow";
import { openSize, openWindow } from "./window";

/**
 * The in-window sparrow's flight (docs/sparrow.md): after its first rest it
 * takes off, crosses a wide stretch of the window on flapping and gliding
 * wings, and lands on another real perch. The captain: "I also want it to
 * fly across teh screen, sit on panels etc".
 */

test("the sparrow takes off after its first rest, crosses the window and lands again", async () => {
  await commands.emulateReducedMotion("no-preference");
  await openSize();
  await openWindow(fakeBridge(subscribed(freshHome())));
  await ready();
  const root = layer();
  if (!root) throw new Error("No sparrow layer");
  await waitFor(() => root.sparrowPose?.state === "perched", "the sparrow's first perch");

  const started = performance.now();
  await waitFor(() => root.sparrowPose?.state === "flying", "the sparrow to take off", 8_000);
  let minimumX = root.sparrowPose?.x ?? 0;
  let maximumX = minimumX;
  const clips = new Set<string>();
  let takeoffAt = 0;
  await waitFor(
    () => {
      const current = root.sparrowPose;
      if (!current) return false;
      clips.add(current.clip);
      minimumX = Math.min(minimumX, current.x);
      maximumX = Math.max(maximumX, current.x);
      if (current.state === "flying" && !takeoffAt) takeoffAt = performance.now();
      return current.state === "perched" && performance.now() - started > 50;
    },
    "the sparrow to land on a perch",
    12_000,
  );
  const flightMs = performance.now() - takeoffAt;
  expect(maximumX - minimumX, "the flight crosses a wide stretch of the window").toBeGreaterThan(
    250,
  );
  expect(clips.has("Flap"), "the wings flap in flight").toBe(true);
  expect(clips.has("Glide"), "the wings glide mid-flight").toBe(true);
  expect(flightMs, "the flight lasts a visible flight, not a jump").toBeGreaterThan(1_500);
  expect(root.sparrowPose?.state).toBe("perched");
  await expect
    .poll(() => perchesOnChrome(), { message: "the landing rests on a real perch" })
    .toBe(true);
}, 45_000);
