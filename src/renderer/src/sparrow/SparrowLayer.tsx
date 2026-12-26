import { useCallback, useEffect, useRef, useState } from "react";
import { useAnimationLoop } from "../character/motion";
import { onReducedMotionChange, prefersReducedMotion } from "../character/reducedMotion";
import {
  advanceSimulation,
  birdScale,
  type Clip,
  createSimulation,
  flightOrientation,
  perchOrientation,
  readPerches,
  type Simulation,
} from "./geometry";
import { SparrowScene } from "./scene";

type SparrowPhase = "perched" | "flying";

/** What tests and diagnostics can read off the layer without touching WebGL. */
export type SparrowLayerView = HTMLElement & {
  sparrowFrames?: number;
  sparrowPose?: { x: number; y: number; state: SparrowPhase; clip: Clip; perch: string | null };
};

function writeAttribute(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function shortestTurn(from: number): number {
  let turn = from;
  while (turn > Math.PI) turn -= Math.PI * 2;
  while (turn < -Math.PI) turn += Math.PI * 2;
  return turn;
}

/**
 * The in-window sparrow (docs/sparrow.md): one pointer-events-none layer
 * above the rails, cards and top bar, drawing the rigged CC0 House Sparrow
 * on a transparent WebGL canvas. It perches on panel headers, the message
 * box's rim and the top bar, flies a spline across the window between them,
 * pauses while the window cannot be seen and paints one still frame under
 * reduced motion. Nothing here takes focus, pointer input or network access.
 */
export function SparrowLayer() {
  const layerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<SparrowScene | null>(null);
  const simulationRef = useRef<Simulation | null>(null);
  const visualRef = useRef<{ yaw: number; pitch: number; roll: number } | null>(null);
  const lastFrameAtRef = useRef<number | null>(null);
  const framesRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [reduced, setReduced] = useState(() => prefersReducedMotion());
  const [layoutRevision, setLayoutRevision] = useState(0);

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    // A fresh canvas per mount, not a React-rendered one: StrictMode remounts
    // the effect and the disposed renderer gives up its canvas's context.
    const canvas = document.createElement("canvas");
    canvas.dataset.sparrowCanvas = "";
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.pointerEvents = "none";
    layer.appendChild(canvas);
    canvasRef.current = canvas;
    let cancelled = false;
    const scene = new SparrowScene(canvas);
    sceneRef.current = scene;
    void scene.load().then((loaded) => {
      if (cancelled) return;
      if (loaded) setReady(true);
      else setUnavailable(true);
    });
    return () => {
      cancelled = true;
      scene.dispose();
      canvas.remove();
      if (canvasRef.current === canvas) canvasRef.current = null;
      if (sceneRef.current === scene) sceneRef.current = null;
    };
  }, []);

  useEffect(() => onReducedMotionChange(() => setReduced(prefersReducedMotion())), []);

  // Under reduced motion the loop paints one frame and stops, so a window
  // resize, rail fold or new panel needs a fresh still frame: watch the
  // chrome's boxes and bump the loop's reset key. Motion needs no watcher,
  // since its loop reads the boxes itself on every frame.
  useEffect(() => {
    if (!reduced) return;
    let queued = 0;
    const bump = () => {
      cancelAnimationFrame(queued);
      queued = requestAnimationFrame(() => setLayoutRevision((value) => value + 1));
    };
    const watched = new Set<Element>();
    const sizes = new ResizeObserver(bump);
    const watch = () => {
      const next = new Set(
        document.querySelectorAll(
          "[data-rail], [data-side-panel], [data-topbar], [data-prompt-dock]",
        ),
      );
      for (const element of watched) if (!next.has(element)) sizes.unobserve(element);
      for (const element of next) if (!watched.has(element)) sizes.observe(element);
      watched.clear();
      for (const element of next) watched.add(element);
    };
    watch();
    const changes = new MutationObserver(() => {
      watch();
      bump();
    });
    changes.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "hidden",
        "style",
        "data-side-panel-collapsed",
        "data-side-panel-held",
        "data-side-panel-folded",
        "data-rail-lifted",
        "data-rails-folded",
        "data-card-maximized",
      ],
    });
    window.addEventListener("resize", bump);
    return () => {
      cancelAnimationFrame(queued);
      window.removeEventListener("resize", bump);
      sizes.disconnect();
      changes.disconnect();
    };
  }, [reduced]);

  const frame = useCallback((now: number, paint: boolean) => {
    const layer = layerRef.current;
    const canvas = canvasRef.current;
    const scene = sceneRef.current;
    if (!layer || !canvas || !scene) return;
    if (!paint) {
      // Hidden: give the drawing buffer back, as the crew's canvases do.
      if (document.hidden) scene.release();
      return;
    }
    if (scene.status !== "ready") return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 2 || height < 2) return;
    scene.resize(width, height);
    const viewport = { width, height };
    const perches = readPerches(document);
    const reducedNow = prefersReducedMotion();
    let simulation = simulationRef.current ?? createSimulation(perches, viewport);
    let stepSeconds = 0;
    if (reducedNow) {
      simulation = advanceSimulation(simulation, 0, perches, viewport);
      lastFrameAtRef.current = now;
    } else {
      const last = lastFrameAtRef.current;
      lastFrameAtRef.current = now;
      stepSeconds = last === null ? 0 : Math.min(0.05, Math.max(0, (now - last) / 1000));
      simulation = advanceSimulation(simulation, stepSeconds, perches, viewport);
    }
    simulationRef.current = simulation;

    const flying = simulation.phase === "fly" && simulation.path !== null;
    const desired =
      flying && simulation.path
        ? flightOrientation(
            simulation.path,
            Math.min(1, simulation.phaseTime / simulation.path.duration),
          )
        : perchOrientation(simulation.position, viewport);
    let visual = visualRef.current;
    if (!visual || reducedNow) {
      visual = { ...desired };
    } else {
      const follow = 1 - Math.exp(-8 * stepSeconds);
      visual = {
        yaw: visual.yaw + shortestTurn(desired.yaw - visual.yaw) * follow,
        pitch: visual.pitch + (desired.pitch - visual.pitch) * follow,
        roll: visual.roll + (desired.roll - visual.roll) * follow,
      };
    }
    visualRef.current = visual;
    scene.applyPose({
      x: simulation.position.x,
      y: simulation.position.y,
      yaw: visual.yaw,
      pitch: visual.pitch,
      roll: visual.roll,
      scale: birdScale(viewport),
      clip: simulation.clip,
    });
    if (!scene.draw(reducedNow ? 0 : stepSeconds)) return;

    framesRef.current += 1;
    const state: SparrowPhase = simulation.phase === "perch" ? "perched" : "flying";
    const perch = simulation.phase === "perch" ? simulation.perchId : simulation.targetId;
    writeAttribute(layer, "data-sparrow-state", state);
    writeAttribute(layer, "data-sparrow-clip", simulation.clip);
    writeAttribute(layer, "data-sparrow-perch", perch ?? "");
    if (simulation.phase === "perch") {
      writeAttribute(
        layer,
        "data-sparrow-foot",
        `${Math.round(simulation.position.x)},${Math.round(simulation.position.y)}`,
      );
    }
    const view = layer as SparrowLayerView;
    view.sparrowFrames = framesRef.current;
    view.sparrowPose = {
      x: simulation.position.x,
      y: simulation.position.y,
      state,
      clip: simulation.clip,
      perch: perch ?? null,
    };
  }, []);

  useAnimationLoop(frame, ready ? (reduced ? layoutRevision : 0) : "loading");

  return (
    <div
      ref={layerRef}
      data-sparrow-layer=""
      data-sparrow-state={unavailable ? "unavailable" : "loading"}
      data-sparrow-clip="Perch"
      data-sparrow-perch=""
      data-sparrow-foot=""
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 15,
        pointerEvents: "none",
        overflow: "hidden",
      }}
    ></div>
  );
}
