import { type RefObject, useEffect, useState } from "react";
import { CARD_SIZES } from "../cards/cardGeometry";
import { SCROLLING_RAIL } from "../plugins/railRoom";
import { PROMPT_MIN_WIDTH } from "./promptGeometry";

/**
 * What the main message's foot stands on (docs/renderer.md, "Collapsed
 * headers under the input"). The input is pinned by its bottom above the
 * window's floor (`--prompt-floor`, design/styles.css), and two things hang
 * there: its own notices, and the collapsed side panels at a rail's foot.
 * A collapsed panel keeps its header on its rail and takes no card room, so
 * in a window narrow enough that the input shares columns with that header,
 * the input would be drawn over it once its foot came down to the header's
 * top: in a short window, or over a stack of collapsed headers.
 *
 * An expanded panel stands on its rail's floor, and the input is centred on
 * the window, so on a page narrow enough that the input shares a rail's
 * columns the panel would run under it. That rail ends above the input
 * instead (`data-rail-lifted`, docs/renderer.md "Expanded panels beside the
 * input"), and its foot holds no header the input could stand on. So does
 * the rail that scrolls instead of folding (plugins/railRoom.ts,
 * `SCROLLING_RAIL`) once its panels need more than its whole height.
 */

/** A box's edges, as `getBoundingClientRect()` gives them. */
type Edges = { left: number; right: number; top: number };

/** Sub-pixel rounding between two boxes laid out by the same engine is no overlap. */
const ROUNDING = 0.5;

/**
 * How high above the floor the highest of `headers` that shares columns
 * with `input` reaches, in px; 0 when none does. A header is drawn only
 * inside its rail, which folds to nothing while a wide card takes the room.
 */
export function headersReach(
  input: Edges,
  headers: readonly { header: Edges; rail: Edges }[],
  floor: number,
): number {
  let top = floor;
  for (const { header, rail } of headers) {
    const left = Math.max(input.left, header.left, rail.left);
    const right = Math.min(input.right, header.right, rail.right);
    if (right - left > ROUNDING) top = Math.min(top, header.top);
  }
  return Math.max(0, floor - top);
}

/** The air the input keeps from a rail's columns before that rail ends above it (`--space-4`). */
const RAIL_AIR = 16;

/**
 * Whether `input` shares `rail`'s columns, with `RAIL_AIR` to spare on
 * either side. A folded rail is drawn nowhere, so it shares nothing.
 */
function sharesColumns(
  input: Pick<Edges, "left" | "right">,
  rail: Pick<Edges, "left" | "right">,
): boolean {
  return (
    rail.right - rail.left > ROUNDING &&
    input.left < rail.right + RAIL_AIR &&
    input.right > rail.left - RAIL_AIR
  );
}

/**
 * A rail's expanded panels, what has the input to clear when it shares their
 * columns. A held one still counts (`data-side-panel-held`: open at the
 * rail's full height, folded only to clear the input, by the lift or the
 * header-only fallback): dropping the mark for that fold would bring the
 * panel back, and the two would take turns. One too tall even there, or that
 * left its rail, does not.
 */
const EXPANDED_PANEL =
  ":scope > [data-side-panel]:not([data-side-panel-off-rail]):is(:not([data-side-panel-collapsed], [hidden]), [data-side-panel-held])";

/**
 * How many headers the room ladder (plugins/Rail.tsx), run over the rail's
 * whole height, leaves at its foot (`FOOT_COUNT`) and, folded to headers
 * only, on all of it (`HEADER_COUNT`), More included. The rail that scrolls
 * instead of folding counts only its collapsed headers at its foot, none
 * while it overflows: it is never drawn as headers only. Neither depends on
 * what this hook decides.
 */
export const FOOT_COUNT = "data-rail-foot";
export const HEADER_COUNT = "data-rail-headers";

/**
 * Set by plugins/Rail.tsx on the rail that scrolls instead of folding while
 * its panels need more than its whole height. Beside the input it ends above
 * it with or without an expanded panel: scrolled, its foot holds no header
 * that stays put for the input to stand on. Like the counts, it never depends
 * on what this hook decides.
 */
export const OVERFLOWS = "data-rail-overflows";

/** Reads CSS lengths in px on one probe, outside the rails, whose children these observers watch. */
function withProbe<T>(read: (px: (value: string) => number) => T): T {
  const probe = document.createElement("div");
  document.body.append(probe);
  try {
    return read((value) => {
      probe.style.cssText = `position:absolute;visibility:hidden;height:${value}`;
      return probe.getBoundingClientRect().height;
    });
  } finally {
    probe.remove();
  }
}

/** `count` headers stacked on `rail`, with the rail's gap between them. */
function headerStack(rail: HTMLElement, count: number, px: (value: string) => number): number {
  const gap = Number.parseFloat(getComputedStyle(rail).rowGap) || 0;
  return Math.max(0, count * (px("var(--rail-header-height)") + gap) - gap);
}

/**
 * The room `rail` keeps under its top band once it ends above a one-line
 * input that stands on `stacked` headers, or on `base` (design/styles.css)
 * where that is higher. The typed draft is left out: counting it would let
 * an answer read from this undo itself.
 */
function liftedRoom(
  rail: HTMLElement,
  stacked: number,
  px: (value: string) => number,
  base = "var(--prompt-floor-base)",
): number {
  const standsOn = stacked === 0 ? 0 : headerStack(rail, stacked, px) + px("var(--space-4)");
  const taken = px(
    `calc(var(--space-8) + max(${base}, ${standsOn}px) + var(--prompt-height) + 108px + var(--space-4))`,
  );
  return (rail.parentElement?.clientHeight ?? 0) - taken;
}

/**
 * Whether `rail`, ended above a one-line input that stands on `stacked`
 * headers, could still show a header for each of its panels. Lifting one that
 * could not would send panels into More with no room to bring any back.
 */
function liftedRoomShowsHeaders(rail: HTMLElement, stacked: number): boolean {
  return withProbe((px) => {
    const panels = rail.querySelectorAll(
      ":scope > [data-side-panel]:not([data-side-panel-off-rail])",
    ).length;
    return liftedRoom(rail, stacked, px) >= headerStack(rail, panels, px);
  });
}

/**
 * The input's width with no rail asking it to narrow: the regular card's,
 * less the rails' asks where those leave less (`--occupied-rail-*`).
 */
export const PROMPT_USUAL_WIDTH = `min(${CARD_SIZES.regular}px, calc(100vw - var(--occupied-rail-left, 0px) - var(--occupied-rail-right, 0px) - 2 * var(--space-4)))`;

/** Published while the input is drawn narrower than `PROMPT_USUAL_WIDTH`, in px. */
export const PROMPT_NARROWED = "--prompt-narrowed";

/** Published while the narrowed input stands aside from where it is centred, in px. */
export const PROMPT_SHIFTED = "--prompt-shifted";

/**
 * How far right of the window's middle the input is centred, as a CSS sum:
 * under the card's column (`cardShift`, px), and aside where the narrowed
 * input must stand clear of a rail (`PROMPT_SHIFTED`). Its notices and a key
 * hint drawn above it (./KeyHintBox) centre on it by this same sum.
 */
export const promptAside = (cardShift: number) => `(${cardShift}px + var(${PROMPT_SHIFTED}, 0px))`;

/** How the input is drawn instead of at its usual width and place, in px. */
type Narrowing = { width: number; shift: number };

/**
 * How wide the input is drawn, and how far aside, to stand clear of the
 * headers at another rail's foot, so that the rail that scrolls instead of
 * folding keeps a usable room above it (outside request #2822): one header
 * and the four-row minimum. Standing on a tall stack of them, beside that
 * rail, would lift the input so far that the rail's room above it shrinks to
 * nothing. Centred, the input narrows on both sides, to end where each rail
 * it stood on draws its headers. Where that would take it below its narrowest
 * width, it keeps that width and stands aside only as far as it must to end
 * there, over the rail that scrolls, which ends above it; where even that
 * leaves no room inside the window's margin, it keeps its usual width.
 *
 * Its notices take its width and can wrap taller, so `noticesAt` lays the
 * input out at its usual width and place (no narrowing) or at a candidate
 * and gives their height there, in px. A candidate is kept only when the
 * floor its own notices leave it gives the rail more room than standing on
 * the headers at the usual width did; otherwise narrowing gains nothing.
 *
 * Read with the input at its usual width and place (`usual`), from the
 * rails' boxes, the box the input is placed in (`frame`) and the headers the
 * room ladder leaves at each rail's foot, none of which narrowing changes,
 * so the answer cannot undo itself. While a card is up the headers step
 * aside and nothing narrows.
 */
function narrowedWidth(
  usual: Pick<Edges, "left" | "right">,
  rails: readonly HTMLElement[],
  frame: Pick<Edges, "left" | "right">,
  cardUp: boolean,
  noticesAt: (narrowing?: Narrowing) => number,
): Narrowing | undefined {
  const scrolling = rails.find((rail) => rail.getAttribute("data-rail") === SCROLLING_RAIL);
  if (
    cardUp ||
    !scrolling ||
    !sharesColumns(usual, scrolling.getBoundingClientRect()) ||
    !(scrolling.querySelector(EXPANDED_PANEL) !== null || scrolling.hasAttribute(OVERFLOWS))
  )
    return undefined;
  const under = rails.filter(
    (rail) =>
      rail !== scrolling && overHeaders(usual, rail) && Number(rail.getAttribute(FOOT_COUNT)) > 0,
  );
  if (under.length === 0) return undefined;
  const stacked = Math.max(...under.map((rail) => Number(rail.getAttribute(FOOT_COUNT))));
  const floorUnder = (notices: number) =>
    `max(var(--prompt-floor-window), calc(${notices}px + var(--space-2)))`;
  const asBuilt = floorUnder(noticesAt());
  const room = withProbe((px) => liftedRoom(scrolling, stacked, px, asBuilt));
  const usable = withProbe((px) =>
    px("calc(var(--rail-header-height) + var(--rail-body-min-height))"),
  );
  if (room >= usable) return undefined;
  const centre = (usual.left + usual.right) / 2;
  const columns = under.map(headerColumns);
  const right = columns.filter((box) => box.left >= centre);
  const left = columns.filter((box) => box.left < centre);
  const half = Math.min(
    ...right.map((box) => box.left - centre),
    ...left.map((box) => centre - box.right),
  );
  let candidate: Narrowing;
  if (2 * half >= PROMPT_MIN_WIDTH) candidate = { width: 2 * half, shift: 0 };
  else {
    const margin = withProbe((px) => px("var(--space-4)"));
    const from = Math.max(frame.left + margin, ...left.map((box) => box.right));
    const to = Math.min(frame.right - margin, ...right.map((box) => box.left));
    if (to - from < PROMPT_MIN_WIDTH) return undefined;
    const middle = Math.min(
      Math.max(centre, from + PROMPT_MIN_WIDTH / 2),
      to - PROMPT_MIN_WIDTH / 2,
    );
    candidate = { width: PROMPT_MIN_WIDTH, shift: middle - centre };
  }
  const drawn = floorUnder(noticesAt(candidate));
  const gained = withProbe((px) => liftedRoom(scrolling, 0, px, drawn)) - room;
  return gained > ROUNDING ? candidate : undefined;
}

/** Where `rail` draws its headers: inside its padding, without the air a lift keeps. */
function headerColumns(rail: HTMLElement): Pick<Edges, "left" | "right"> {
  const box = rail.getBoundingClientRect();
  const style = getComputedStyle(rail);
  return {
    left: box.left + (Number.parseFloat(style.paddingLeft) || 0),
    right: box.right - (Number.parseFloat(style.paddingRight) || 0),
  };
}

/** Whether `input` is drawn over the headers on `rail` (`headerColumns`). */
function overHeaders(input: Pick<Edges, "left" | "right">, rail: HTMLElement): boolean {
  const columns = headerColumns(rail);
  return Math.min(input.right, columns.right) - Math.max(input.left, columns.left) > ROUNDING;
}

/**
 * Which of the `wanted` rails have no room for their headers above `input`.
 * A rail drawn as headers only puts all of them under the input, which can
 * only take room from another, so each pass adds rails and none leaves. The
 * rail that scrolls instead of folding is never one: it scrolls to its
 * headers in whatever room it has.
 */
function railsWithoutRoom(
  input: Pick<Edges, "left" | "right">,
  rails: readonly HTMLElement[],
  wanted: ReadonlySet<HTMLElement>,
  cardUp: boolean,
): ReadonlySet<HTMLElement> {
  const without = new Set<HTMLElement>();
  const stacked = (rail: HTMLElement) =>
    Math.max(
      0,
      ...rails
        .filter((other) => other !== rail && overHeaders(input, other))
        .map((other) => Number(other.getAttribute(without.has(other) ? HEADER_COUNT : FOOT_COUNT))),
    );
  for (let added = true; added; ) {
    added = false;
    for (const rail of wanted) {
      if (
        without.has(rail) ||
        rail.getAttribute("data-rail") === SCROLLING_RAIL ||
        liftedRoomShowsHeaders(rail, cardUp ? 0 : stacked(rail))
      )
        continue;
      without.add(rail);
      added = true;
    }
  }
  return without;
}

/** Set on a rail that ends above the input (design/styles.css). */
const LIFTED = "data-rail-lifted";

/**
 * Sent to each rail once `usePromptFoot` has marked it, so a rail reads the
 * room the input leaves it: on Home's return from Settings, the first is the
 * room it has there.
 */
export const FOOT_PUBLISHED = "inf-prompt-foot-published";

/**
 * Set instead on a rail that should end above the input and has no room there
 * for its headers: it keeps the window's height with its panels folded to
 * their headers (plugins/Rail.tsx), which the input stands on.
 */
export const HEADERS_ONLY = "data-rail-headers-only";

/**
 * The headers an input can come down onto: collapsed panels at the foot of
 * a rail that does not already end above it, and every header of a rail drawn
 * as headers only, which stacks them all there (design/styles.css).
 */
const FOOT_HEADERS = [
  `[data-rail]:not([${LIFTED}]) > :is([data-side-panel][data-side-panel-collapsed][data-side-panel-placement-y="bottom"], [data-rail-more]):not([hidden])`,
  `[data-rail][${HEADERS_ONLY}] > [data-side-panel][data-side-panel-collapsed]:not([hidden])`,
].join(", ");

/** Set on the document while the input's foot would stand on those headers. */
const ON_PANELS = "data-prompt-on-panels";

function readPx(styles: CSSStyleDeclaration, name: string): number {
  const value = Number.parseFloat(styles.getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

/**
 * Publishes what the input's foot stands on: the notices' height under it
 * as `--prompt-notices`, how high the collapsed headers it shares columns
 * with reach as `--prompt-panels`, and whether that is above where the
 * window and the notices put the foot (`data-prompt-on-panels`). Returns how
 * far the headers lift the foot now, which the composer's growth gives up
 * so its top stays clear of the Firstmate's frame. It also marks each rail
 * with an expanded or held panel whose columns the input shares and room
 * above it for its headers (`data-rail-lifted`), or without that room
 * `data-rail-headers-only`, and lifts the rail that scrolls instead of
 * folding beside the input while it overflows (`OVERFLOWS`).
 *
 * A header that steps aside while a card is up keeps its box, so what this
 * reads never depends on what it decided, and the two cannot take turns.
 * A rail's mark reads columns, which ending above the input leaves alone,
 * and which panels fit down to the window's bottom, which the room it takes
 * does not change (docs/renderer.md, "Expanded panels beside the input").
 */
export function usePromptFoot(
  dockRef: RefObject<HTMLElement | null>,
  noticesRef: RefObject<HTMLElement | null>,
): number {
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const dock = dockRef.current;
    const notices = noticesRef.current;
    if (!dock || !notices) return;
    const root = document.documentElement;
    const rails = [...document.querySelectorAll<HTMLElement>("[data-rail]")];
    const publish = () => {
      const noticesHeight = () =>
        notices.childElementCount > 0 ? notices.getBoundingClientRect().height : 0;
      const cardUp = root.hasAttribute("data-card-stack-open");
      // The narrowing is judged with the input and its notices laid out at
      // their usual width and place, then at its candidate, each read before
      // anything is drawn; only the root's style changes, which none of the
      // window's observers watch.
      const narrowTo = (narrowing?: Narrowing) => {
        if (narrowing) root.style.setProperty(PROMPT_NARROWED, `${narrowing.width}px`);
        else root.style.removeProperty(PROMPT_NARROWED);
        if (narrowing?.shift) root.style.setProperty(PROMPT_SHIFTED, `${narrowing.shift}px`);
        else root.style.removeProperty(PROMPT_SHIFTED);
      };
      narrowTo();
      const frame = dock.offsetParent?.getBoundingClientRect() ?? {
        left: 0,
        right: window.innerWidth,
      };
      narrowTo(
        narrowedWidth(dock.getBoundingClientRect(), rails, frame, cardUp, (narrowing) => {
          narrowTo(narrowing);
          return noticesHeight();
        }),
      );
      root.style.setProperty("--prompt-notices", `${noticesHeight()}px`);
      const input = dock.getBoundingClientRect();
      const wanted = new Set(
        rails.filter(
          (rail) =>
            sharesColumns(input, rail.getBoundingClientRect()) &&
            (rail.querySelector(EXPANDED_PANEL) !== null || rail.hasAttribute(OVERFLOWS)),
        ),
      );
      const without = railsWithoutRoom(input, rails, wanted, cardUp);
      for (const rail of rails) {
        rail.toggleAttribute(LIFTED, wanted.has(rail) && !without.has(rail));
        rail.toggleAttribute(HEADERS_ONLY, without.has(rail));
      }
      const headers = [...document.querySelectorAll<HTMLElement>(FOOT_HEADERS)].flatMap((header) =>
        header.parentElement
          ? [
              {
                header: header.getBoundingClientRect(),
                rail: header.parentElement.getBoundingClientRect(),
              },
            ]
          : [],
      );
      // The floor `bottom` counts from is the dock's containing block, which
      // keeps the fraction a Size leaves in the page's height (a 640px window
      // at 150% is 426.67 page px). `innerHeight` rounds it, down on some
      // displays, and a floor read from it puts the input over the headers by
      // the fraction.
      const floor = dock.offsetParent?.getBoundingClientRect().bottom ?? window.innerHeight;
      const reach = headersReach(input, headers, floor);
      root.style.setProperty("--prompt-panels", `${reach}px`);
      const styles = getComputedStyle(root);
      const base = readPx(styles, "--prompt-floor-base");
      root.toggleAttribute(ON_PANELS, reach > base + ROUNDING);
      const next = Math.max(0, readPx(styles, "--prompt-floor") - base);
      setLift((held) => (Math.abs(held - next) < ROUNDING ? held : next));
      for (const rail of rails) rail.dispatchEvent(new Event(FOOT_PUBLISHED));
    };
    // A rail folding, a panel collapsing or the window changing changes a
    // box's size; a panel coming or going, or moving on its rail, changes
    // the rail's children or the panel's own attributes; a card coming up
    // or the last one going changes where the foot stands. A window only
    // narrowed moves the input across the rails without resizing either.
    const sizes = new ResizeObserver(publish);
    const changes = new MutationObserver(() => {
      watch();
      publish();
    });
    const watch = () => {
      for (const rail of rails)
        changes.observe(rail, {
          childList: true,
          attributeFilter: [FOOT_COUNT, HEADER_COUNT, OVERFLOWS],
        });
      for (const panel of document.querySelectorAll("[data-rail] > *")) {
        sizes.observe(panel);
        changes.observe(panel, {
          attributeFilter: [
            "hidden",
            "data-side-panel-collapsed",
            "data-side-panel-folded",
            "data-side-panel-held",
            "data-side-panel-off-rail",
            "data-side-panel-placement-y",
          ],
        });
      }
    };
    for (const box of [dock, notices, ...rails]) sizes.observe(box);
    changes.observe(root, { attributeFilter: ["data-card-stack-open"] });
    watch();
    window.addEventListener("resize", publish);
    return () => {
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", publish);
      root.style.removeProperty("--prompt-notices");
      root.style.removeProperty("--prompt-panels");
      root.style.removeProperty(PROMPT_NARROWED);
      root.style.removeProperty(PROMPT_SHIFTED);
      root.removeAttribute(ON_PANELS);
      for (const rail of rails) {
        rail.removeAttribute(LIFTED);
        rail.removeAttribute(HEADERS_ONLY);
      }
    };
  }, [dockRef, noticesRef]);
  return lift;
}
