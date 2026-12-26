/**
 * The sparrow's places in the window and its flight between them
 * (docs/sparrow.md). Pure geometry: the DOM reading turns the window's
 * chrome into perch points, and the simulation turns those points into a
 * flight path and a perch-to-perch timeline.
 */

export type Box = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number };

export type PerchKind = "panel" | "topbar" | "dock";
export type Perch = {
  id: string;
  kind: PerchKind;
  /** Feet position in window pixels. */
  x: number;
  y: number;
};

export type PanelBox = { id: string; header: Box };
export type Layout = {
  viewport: Viewport;
  panels: PanelBox[];
  topbar: Box | null;
  topbarStart: Box | null;
  topbarActions: Box | null;
  topbarPill: Box | null;
  dock: Box | null;
};

// i18n-exempt: animation clip names inside the GLB, never shown to a person
export const CLIP_NAMES = {
  perch: "Perch",
  flap: "Flap",
  glide: "Glide",
} as const;

export type Clip = (typeof CLIP_NAMES)[keyof typeof CLIP_NAMES];
export type Phase = "perch" | "fly";
export type Orientation = { yaw: number; pitch: number; roll: number };

export type FlightPath = {
  from: Point;
  toId: string;
  waypoints: [Point, Point, Point, Point, Point];
  length: number;
  duration: number;
};

export type Simulation = {
  time: number;
  phase: Phase;
  phaseTime: number;
  dwell: number;
  perchId: string | null;
  targetId: string | null;
  position: Point;
  path: FlightPath | null;
  clip: Clip;
  random: number;
  flightIndex: number;
};

const PANEL_MIN_WIDTH = 110;
const TOPBAR_GAP_MIN = 88;
const DOCK_MIN_WIDTH = 140;
/** Keep a perch point this far inside the window's horizontal edges. */
const EDGE_INSET = 34;
/** First rest on screen, then the perch-to-perch rhythm. */
export const FIRST_DWELL_SECONDS = 2.4;
const REST_MIN_SECONDS = 3.2;
const REST_SPREAD_SECONDS = 2.6;
/** A flight needs this long at least; the spline's length sets the rest. */
const FLIGHT_MIN_SECONDS = 3.4;
const FLIGHT_MAX_SECONDS = 6.2;
const FLIGHT_SPEED = 310;
/** Root path height above the window's top, where spread wings cannot clip. */
const FLIGHT_CEILING = 86;
const GLIDE_FROM = 0.42;
const GLIDE_UNTIL = 0.62;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function nextRandom(state: number): [value: number, seed: number] {
  const seed = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return [seed / 4294967296, seed];
}

/** Where along a panel header the bird sits: off-centre by a stable amount per panel. */
function panelPerchX(panel: PanelBox, viewport: Viewport): number {
  const room = Math.min(panel.header.width * 0.22, 54);
  const offset = ((hash(panel.id) % 2001) / 1000 - 1) * room;
  const x = panel.header.left + panel.header.width / 2 + offset;
  return clamp(x, EDGE_INSET, Math.max(EDGE_INSET, viewport.width - EDGE_INSET));
}

/** The widest empty stretch of the top bar, between the bar's own controls. */
function topbarGap(layout: Layout): [number, number] | null {
  const bar = layout.topbar;
  if (!bar) return null;
  const left = Math.max(bar.left, layout.topbarStart?.right ?? bar.left);
  const right = Math.min(bar.right, layout.topbarActions?.left ?? bar.right);
  if (right - left < TOPBAR_GAP_MIN) return null;
  const pill = layout.topbarPill;
  const gaps: [number, number][] = [];
  if (pill && pill.left > left && pill.right < right) {
    gaps.push([left, pill.left], [pill.right, right]);
  } else {
    gaps.push([left, right]);
  }
  let best = gaps[0] as [number, number];
  for (const gap of gaps) if (gap[1] - gap[0] > best[1] - best[0]) best = gap;
  return best[1] - best[0] >= TOPBAR_GAP_MIN ? best : null;
}

/**
 * Every place the bird may sit, in the order the layer prefers them: panel
 * headers first, then the message box's rim, then the top bar's clearest gap.
 */
export function perchesFromLayout(layout: Layout): Perch[] {
  const { viewport } = layout;
  const perches: Perch[] = [];
  for (const panel of layout.panels) {
    const header = panel.header;
    if (header.width < PANEL_MIN_WIDTH || header.height <= 0) continue;
    if (header.top < 0 || header.top >= viewport.height - 8) continue;
    perches.push({
      id: `panel:${panel.id}`,
      kind: "panel",
      x: panelPerchX(panel, viewport),
      y: Math.max(0, header.top),
    });
  }
  const dock = layout.dock;
  if (dock && dock.width >= DOCK_MIN_WIDTH && dock.height > 0) {
    const x = clamp(
      dock.left + Math.min(dock.width * 0.15, 84),
      EDGE_INSET,
      Math.max(EDGE_INSET, viewport.width - EDGE_INSET),
    );
    const y = clamp(dock.top, 0, viewport.height - 8);
    perches.push({ id: "dock", kind: "dock", x, y });
  }
  if (layout.topbar) {
    const gap = topbarGap(layout);
    if (gap) {
      const x = clamp(gap[0] + (gap[1] - gap[0]) / 2, EDGE_INSET, viewport.width - EDGE_INSET);
      // Feet on the bar's lower edge: its height is the room the folded bird needs above them.
      perches.push({ id: "topbar", kind: "topbar", x, y: layout.topbar.bottom });
    }
  }
  return perches;
}

function boxOf(rect: DOMRect | null): Box | null {
  if (!rect || rect.width < 1 || rect.height < 1) return null;
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

/** Read the window's chrome as perch boxes. Missing pieces simply give no perch. */
export function readLayout(root: ParentNode = document): Layout {
  const doc = root instanceof Document ? root : (root.ownerDocument ?? document);
  const viewport = {
    width: doc.documentElement.clientWidth || window.innerWidth,
    height: doc.documentElement.clientHeight || window.innerHeight,
  };
  const rectOf = (selector: string): Box | null => {
    const element = root.querySelector(selector);
    return element ? boxOf(element.getBoundingClientRect()) : null;
  };
  const panels: PanelBox[] = [];
  for (const panel of root.querySelectorAll("[data-rail] > [data-side-panel]")) {
    if (panel.hasAttribute("hidden") || panel.hasAttribute("data-side-panel-off-rail")) continue;
    const id = panel.getAttribute("data-side-panel");
    const header = boxOf(panel.querySelector(":scope > header")?.getBoundingClientRect() ?? null);
    if (!id || !header) continue;
    panels.push({ id, header });
  }
  return {
    viewport,
    panels,
    topbar: rectOf("[data-topbar]"),
    topbarStart: rectOf("[data-topbar-start]"),
    topbarActions: rectOf("[data-topbar-actions]"),
    topbarPill: rectOf('[data-topbar] [data-project-focus="closed"]'),
    dock: rectOf("[data-prompt-dock]"),
  };
}

export function readPerches(root: ParentNode = document): Perch[] {
  return perchesFromLayout(readLayout(root));
}

/** The bird's pixels per metre: about 49 px tall in an 800 px window. */
export function birdScale(viewport: Viewport): number {
  const relative = Math.min(viewport.width / 1200, viewport.height / 800);
  return Math.max(240, Math.min(350, relative * 350));
}

export function createSimulation(perches: Perch[], _viewport: Viewport): Simulation {
  const first = perches[0] ?? null;
  return {
    time: 0,
    phase: "perch",
    phaseTime: 0,
    dwell: first ? FIRST_DWELL_SECONDS : Number.POSITIVE_INFINITY,
    perchId: first?.id ?? null,
    targetId: null,
    position: first ? { x: first.x, y: first.y } : { x: 0, y: 0 },
    path: null,
    clip: CLIP_NAMES.perch,
    random: 0x9e3779b9,
    flightIndex: 0,
  };
}

function nearestPerch(position: Point, perches: Perch[], excludeId?: string | null): Perch | null {
  let best: Perch | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const perch of perches) {
    if (excludeId && perch.id === excludeId) continue;
    const distance = Math.hypot(perch.x - position.x, perch.y - position.y);
    if (distance < bestDistance) {
      best = perch;
      bestDistance = distance;
    }
  }
  return best;
}

function chooseTarget(
  sim: Simulation,
  from: Perch,
  perches: Perch[],
): { target: Perch; random: number } {
  // Visit the perches in turn so every panel, the dock and the top bar get a
  // turn; the flight path still crosses the window's far side whichever is
  // next, and the dwell and flight lengths vary from one rest to the next.
  const index = perches.findIndex((perch) => perch.id === from.id);
  const next = perches[(index + 1) % perches.length];
  if (!next || next.id === from.id) return { target: from, random: sim.random };
  return { target: next, random: sim.random };
}

/** A Catmull-Rom spline through its points, parameterised evenly over its spans. */
export function catmullRom(points: Point[], t: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0] as Point;
  const u = clamp(t, 0, 1) * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(u));
  const local = u - index;
  const p0 = points[Math.max(0, index - 1)] as Point;
  const p1 = points[index] as Point;
  const p2 = points[index + 1] as Point;
  const p3 = points[Math.min(points.length - 1, index + 2)] as Point;
  const local2 = local * local;
  const local3 = local2 * local;
  const coordinate = (a: number, b: number, c: number, d: number): number =>
    0.5 *
    (2 * b +
      (-a + c) * local +
      (2 * a - 5 * b + 4 * c - d) * local2 +
      (-a + 3 * b - 3 * c + d) * local3);
  return {
    x: coordinate(p0.x, p1.x, p2.x, p3.x),
    y: coordinate(p0.y, p1.y, p2.y, p3.y),
  };
}

/** The flight's sweep: lift off, cross the window's far side, then come down to the perch. */
function flightWaypoints(
  from: Point,
  target: Perch,
  variant: number,
  viewport: Viewport,
): [Point, Point, Point, Point, Point] {
  const { width, height } = viewport;
  const rng = nextRandom(Math.imul(variant + 1, 2654435761) >>> 0)[0];
  const leftSide = from.x < width / 2;
  // Aim for the far side even when the target is close, so every flight crosses the window.
  const crossX = clamp(
    leftSide ? width * (0.7 + rng * 0.16) : width * (0.3 - rng * 0.16),
    EDGE_INSET + 40,
    width - EDGE_INSET - 40,
  );
  const ceiling = Math.min(FLIGHT_CEILING + 30, height * 0.2);
  const climb = clamp(Math.min(from.y - 70, height * 0.55), ceiling, height - 140);
  const high = clamp(height * (0.24 + rng * 0.12), ceiling, height * 0.45);
  const approach = clamp(
    Math.max(ceiling + 30, Math.min(target.y - 120, height * 0.45)),
    ceiling + 30,
    height - 120,
  );
  return [
    { x: from.x, y: from.y },
    { x: from.x + (crossX - from.x) * 0.34, y: climb },
    { x: crossX, y: high },
    { x: target.x + (crossX - target.x) * 0.28, y: approach },
    { x: target.x, y: target.y },
  ];
}

export function buildFlightPath(
  from: Point,
  target: Perch,
  variant: number,
  viewport: Viewport,
): FlightPath {
  const waypoints = flightWaypoints(from, target, variant, viewport);
  let length = 0;
  let previous = catmullRom(waypoints, 0);
  for (let step = 1; step <= 48; step++) {
    const next = catmullRom(waypoints, step / 48);
    length += Math.hypot(next.x - previous.x, next.y - previous.y);
    previous = next;
  }
  const duration = clamp(length / FLIGHT_SPEED, FLIGHT_MIN_SECONDS, FLIGHT_MAX_SECONDS);
  return { from, toId: target.id, waypoints, length, duration };
}

/** The bird's root position in window pixels at progress `u` of a flight. */
export function sampleFlight(path: FlightPath, u: number): Point {
  return catmullRom(path.waypoints, clamp(u, 0, 1));
}

/**
 * Screen-plane facing for flight: mostly along the tangent, turned a
 * little toward the viewer so spread wings stay visible from the front.
 */
export function flightOrientation(path: FlightPath, u: number): Orientation {
  const epsilon = 0.012;
  const heading = (at: number): Orientation => {
    const before = sampleFlight(path, Math.max(0, at - epsilon));
    const after = sampleFlight(path, Math.min(1, at + epsilon));
    const dx = after.x - before.x;
    const dy = -(after.y - before.y);
    const span = Math.hypot(dx, dy) || 1;
    // A third of the heading points toward the viewer: enough wing surface to read.
    const forward = { x: dx / span, y: dy / span, z: 0.62 };
    const length = Math.hypot(forward.x, forward.y, forward.z) || 1;
    const nx = forward.x / length;
    const ny = forward.y / length;
    const nz = forward.z / length;
    return {
      yaw: Math.atan2(nx, nz),
      pitch: -Math.asin(clamp(ny, -1, 1)),
      roll: 0,
    };
  };
  const now = heading(u);
  const ahead = heading(Math.min(1, u + 0.05));
  let turn = ahead.yaw - now.yaw;
  while (turn > Math.PI) turn -= Math.PI * 2;
  while (turn < -Math.PI) turn += Math.PI * 2;
  return { ...now, roll: clamp(-turn * 1.1, -0.38, 0.38) };
}

/** A perched bird turns slightly toward the window's centre. */
export function perchOrientation(position: Point, viewport: Viewport): Orientation {
  const yaw = clamp(
    ((viewport.width / 2 - position.x) / Math.max(1, viewport.width)) * 1.8,
    -0.55,
    0.55,
  );
  return { yaw, pitch: 0, roll: 0 };
}

export function clipForFlight(u: number): Clip {
  return u >= GLIDE_FROM && u < GLIDE_UNTIL ? CLIP_NAMES.glide : CLIP_NAMES.flap;
}

function beginFlight(next: Simulation, from: Point, target: Perch, viewport: Viewport): Simulation {
  const path = buildFlightPath(from, target, next.flightIndex, viewport);
  return {
    ...next,
    phase: "fly",
    phaseTime: 0,
    perchId: null,
    targetId: target.id,
    path,
    clip: CLIP_NAMES.flap,
    flightIndex: next.flightIndex + 1,
  };
}

function restDuration(sim: Simulation): { dwell: number; random: number } {
  const [roll, random] = nextRandom(sim.random);
  return { dwell: REST_MIN_SECONDS + roll * REST_SPREAD_SECONDS, random };
}

/**
 * One step of the sparrow's life. `dt` is zero for a still frame (reduced
 * motion) and for the first frame back from a hidden window: it syncs the
 * bird to the current layout without moving its clock.
 */
export function advanceSimulation(
  sim: Simulation,
  dt: number,
  perches: Perch[],
  viewport: Viewport,
): Simulation {
  if (perches.length === 0) return { ...sim, phase: "perch", clip: CLIP_NAMES.perch, path: null };
  const byId = new Map(perches.map((perch) => [perch.id, perch]));
  let next: Simulation = { ...sim, time: sim.time + Math.max(0, dt) };
  const step = Math.max(0, dt);

  if (next.phase === "perch") {
    const current = next.perchId ? byId.get(next.perchId) : undefined;
    if (!current) {
      const replacement = nearestPerch(next.position, perches);
      if (!replacement) return next;
      if (!next.perchId && next.position.x === 0 && next.position.y === 0) {
        return {
          ...next,
          perchId: replacement.id,
          position: { x: replacement.x, y: replacement.y },
          clip: CLIP_NAMES.perch,
        };
      }
      if (step === 0) {
        return {
          ...next,
          perchId: replacement.id,
          position: { x: replacement.x, y: replacement.y },
          path: null,
          clip: CLIP_NAMES.perch,
        };
      }
      return beginFlight(next, next.position, replacement, viewport);
    }
    next = {
      ...next,
      position: { x: current.x, y: current.y },
      clip: CLIP_NAMES.perch,
    };
    next.phaseTime += step;
    if (step > 0 && next.phaseTime >= next.dwell) {
      const { target, random } = chooseTarget(next, current, perches);
      next = { ...next, random };
      return beginFlight(next, next.position, target, viewport);
    }
    return next;
  }

  // In flight.
  let path = next.path;
  if (!path) {
    const fallback = nearestPerch(next.position, perches);
    if (!fallback)
      return { ...next, phase: "perch", perchId: null, clip: CLIP_NAMES.perch, path: null };
    return beginFlight(next, next.position, fallback, viewport);
  }
  const target = next.targetId ? byId.get(next.targetId) : undefined;
  if (!target) {
    const replacement = nearestPerch(next.position, perches, null);
    if (!replacement)
      return { ...next, phase: "perch", perchId: null, path: null, clip: CLIP_NAMES.perch };
    if (step === 0) {
      return {
        ...next,
        phase: "perch",
        perchId: replacement.id,
        position: { x: replacement.x, y: replacement.y },
        path: null,
        clip: CLIP_NAMES.perch,
      };
    }
    const progress = clamp(next.phaseTime / path.duration, 0, 1);
    const rebuilt = buildFlightPath(path.from, replacement, next.flightIndex, viewport);
    next = {
      ...next,
      targetId: replacement.id,
      path: rebuilt,
      phaseTime: progress * rebuilt.duration,
      flightIndex: next.flightIndex + 1,
      random: next.random,
    };
    path = rebuilt;
  } else if (Math.hypot(path.waypoints[4].x - target.x, path.waypoints[4].y - target.y) > 0.5) {
    // The perch moved while the bird was approaching it, as a rail fold or
    // window resize moves it; follow the same flight curve to its new place.
    const progress = clamp(next.phaseTime / path.duration, 0, 1);
    const rebuilt = buildFlightPath(path.from, target, next.flightIndex, viewport);
    next = {
      ...next,
      path: rebuilt,
      phaseTime: progress * rebuilt.duration,
      flightIndex: next.flightIndex + 1,
    };
    path = rebuilt;
  }

  next.phaseTime += step;
  const progress = clamp(next.phaseTime / path.duration, 0, 1);
  if (progress >= 1 && target) {
    const rest = restDuration(next);
    return {
      ...next,
      phase: "perch",
      phaseTime: 0,
      perchId: target.id,
      targetId: null,
      position: { x: target.x, y: target.y },
      path: null,
      clip: CLIP_NAMES.perch,
      dwell: rest.dwell,
      random: rest.random,
    };
  }
  return {
    ...next,
    position: sampleFlight(path, progress),
    clip: clipForFlight(progress),
  };
}
