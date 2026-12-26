import { expect } from "vitest";

/**
 * Shared reads for the in-window sparrow's browser tests (docs/sparrow.md).
 * They read the layer's own frame counter and pose, and the window's own
 * chrome boxes, never the WebGL canvas's pixels.
 */

export type SparrowPose = {
  x: number;
  y: number;
  state: "perched" | "flying";
  clip: "Perch" | "Flap" | "Glide";
  perch: string | null;
};
export type SparrowLayer = HTMLElement & { sparrowFrames?: number; sparrowPose?: SparrowPose };

export const layer = () => document.querySelector<SparrowLayer>("[data-sparrow-layer]");
export const canvas = () => document.querySelector<HTMLCanvasElement>("[data-sparrow-canvas]");
export const frames = () => layer()?.sparrowFrames ?? 0;
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function pose(): SparrowPose {
  const current = layer()?.sparrowPose;
  if (!current) throw new Error("No sparrow pose");
  return current;
}

export async function waitFor(
  condition: () => boolean,
  label: string,
  timeout = 15_000,
): Promise<void> {
  const started = performance.now();
  while (performance.now() - started < timeout) {
    if (condition()) return;
    await wait(25);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export async function ready(): Promise<void> {
  await expect
    .poll(() => layer()?.getAttribute("data-sparrow-state"), {
      message: "the sparrow layer draws",
      timeout: 30_000,
    })
    .toMatch(/perched|flying/);
  await waitFor(() => frames() > 0, "the first drawn sparrow frame");
}

export type PerchTarget = { kind: string; y: number; xMin: number; xMax: number };

/** Places the window's chrome offers a sparrow, read independently of the layer. */
export function perchTargets(): PerchTarget[] {
  const targets: PerchTarget[] = [];
  for (const panel of document.querySelectorAll(
    "[data-rail] > [data-side-panel]:not([hidden]):not([data-side-panel-off-rail])",
  )) {
    const header = panel.querySelector(":scope > header");
    if (!header) continue;
    const rect = header.getBoundingClientRect();
    if (rect.width < 110 || rect.height <= 0) continue;
    targets.push({
      kind: `panel:${panel.getAttribute("data-side-panel")}`,
      y: rect.top,
      xMin: rect.left,
      xMax: rect.right,
    });
  }
  const dock = document.querySelector("[data-prompt-dock]")?.getBoundingClientRect();
  if (dock && dock.width >= 140 && dock.height > 0) {
    targets.push({ kind: "dock", y: dock.top, xMin: dock.left, xMax: dock.right });
  }
  const topbar = document.querySelector("[data-topbar]")?.getBoundingClientRect();
  if (topbar && topbar.width > 0) {
    targets.push({ kind: "topbar", y: topbar.bottom, xMin: topbar.left, xMax: topbar.right });
  }
  return targets;
}

export function foot(): { x: number; y: number } | null {
  const value = layer()?.getAttribute("data-sparrow-foot") ?? "";
  const [rawX, rawY] = value.split(",");
  if (rawX === undefined || rawY === undefined || rawX === "" || rawY === "") return null;
  const x = Number(rawX);
  const y = Number(rawY);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function perchesOnChrome(): boolean {
  const at = foot();
  const current = layer()?.sparrowPose;
  if (!at || !current || current.state !== "perched") return false;
  return perchTargets().some(
    (target) => Math.abs(target.y - at.y) < 1.5 && at.x >= target.xMin && at.x <= target.xMax,
  );
}

export function pageHidden(hidden: boolean): void {
  if (hidden) Object.defineProperty(document, "hidden", { value: true, configurable: true });
  else Reflect.deleteProperty(document, "hidden");
  document.dispatchEvent(new Event("visibilitychange"));
}
