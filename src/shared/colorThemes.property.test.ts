import { describe, expect, it } from "vitest";
import { seededRandom } from "../../tests/helpers/seededRandom";
import { randomLook, randomSeed } from "../../tests/helpers/themeLooks";
import {
  BUILT_IN_THEMES,
  CHANGED_TINT,
  contrast,
  shippedTokens,
  workOutTheme,
} from "./colorThemes";

// Rule (docs/themes.md, "Words on the accent"): words on an accent-filled
// control read at least 4.5:1 against its fill, and a primary button under the
// pointer fills with --accent-hover. So for any six colors a person can save
// as a theme, whenever --on-accent reads at least 4.5:1 on the resting
// --accent, it reads at least 4.5:1 on --accent-hover too.
// Each case is six seeded colors: any #rrggbb, an edge of the range (black,
// white, greys, the Light/Dark boundary near 0.6 lightness), or a built-in
// theme's own color, so the backgrounds cover both bases and the words on the
// accent come out as the theme's background, white and Dark's void.

const SEED = 0x14872;
const CASES = 3000;
const FLOOR = 4.5;

describe("words on a hovered accent fill, in any theme", () => {
  it(`hold 4.5:1 wherever they hold it at rest, over ${CASES} seeded themes`, () => {
    const next = seededRandom(SEED);
    let held = 0;
    for (let i = 0; i < CASES; i++) {
      const seed = randomSeed(next);
      const t = workOutTheme(seed).tokens;
      const words = t["--on-accent"] as string;
      if (contrast(words, t["--accent"] as string) < FLOOR) continue;
      held += 1;
      expect(
        contrast(words, t["--accent-hover"] as string),
        JSON.stringify(seed),
      ).toBeGreaterThanOrEqual(FLOOR);
    }
    // Most seeded themes reach the floor at rest, so the rule is tried on them, not skipped.
    expect(held).toBeGreaterThan(CASES / 2);
  });
});

// Rule (the approved plan for a theme's look; docs/themes.md, "A theme's look"): whatever look
// a theme the app accepts asks for, quiet text it sets reads at least 4.5:1 and a scroll bar
// color it sets at least 3:1 on every surface, at rest and under the pointer; and once a look
// sets lines or lowers the glow, field outlines and the focus ring read at least 3:1 there too.
const LOOK_SEED = 0x1a606;
const SURFACES = ["--bg-0", "--bg-1", "--bg-2", "--bg-3"];

/** The least contrast of a line on the surfaces, a see-through one as it lands on each. */
function leastOnSurfaces(color: string, tokens: Record<string, string>): number {
  const [r, g, b, alpha] = color.startsWith("#")
    ? [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)).concat(1)
    : (color.match(/[\d.]+/g) ?? []).map(Number);
  return Math.min(
    ...SURFACES.map((name) => {
      const ground = tokens[name] as string;
      const drawn = [r, g, b].map((value, i) => {
        const under = Number.parseInt(ground.slice(1 + i * 2, 3 + i * 2), 16);
        return Math.round((value as number) * (alpha as number) + under * (1 - (alpha as number)));
      });
      return contrast(
        `#${drawn.map((value) => value.toString(16).padStart(2, "0")).join("")}`,
        ground,
      );
    }),
  );
}

describe("a theme's look, in any theme", () => {
  it(`keeps quiet text, the bar and outlines readable, over ${CASES} seeded themes and looks`, () => {
    const next = seededRandom(LOOK_SEED);
    const tried = { quietText: 0, bar: 0, outlines: 0 };
    for (let i = 0; i < CASES; i++) {
      const seed = randomSeed(next);
      const look = randomLook(next);
      const worked = workOutTheme(seed, look);
      if (worked.faults.length > 0) continue;
      const drawn = { ...worked.tokens, ...worked.look };
      const least = (color: string | undefined) => leastOnSurfaces(color as string, drawn);
      const at = JSON.stringify({ seed, look });
      if (look.quietText !== undefined) {
        tried.quietText += 1;
        expect(least(drawn["--fg-2"]), `quiet text ${at}`).toBeGreaterThanOrEqual(4.5);
      }
      if (look.scrollBar?.color !== undefined) {
        tried.bar += 1;
        expect(least(drawn["--bar-color"]), `bar ${at}`).toBeGreaterThanOrEqual(3);
        expect(
          least(drawn["--bar-color-hover"]),
          `bar under the pointer ${at}`,
        ).toBeGreaterThanOrEqual(3);
      }
      if (look.lines !== undefined || (look.glow !== undefined && look.glow < 100)) {
        tried.outlines += 1;
        expect(
          least(drawn["--field-line"] ?? drawn["--line-1"]),
          `field ${at}`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          least(drawn["--focus-line"] ?? drawn["--line-2"]),
          `focus ${at}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
    // Enough accepted themes set each value that the rule is tried on them, not skipped.
    for (const [value, count] of Object.entries(tried))
      expect(count, value).toBeGreaterThan(CASES / 20);
  });

  // Dark and Light are drawn by the app's own sheets; a look on their colors holds the same floors.
  it("holds them on Dark's and Light's own colors, at no lines and no glow", () => {
    for (const base of ["dark", "light"] as const) {
      const shipped = shippedTokens(base);
      const at = (name: string) => shipped[name] as string;
      const seed = {
        background: at("--bg-0"),
        text: at("--fg-1"),
        accent: at("--accent"),
        hot: at("--hot"),
        danger: at("--danger"),
        captain: at("--captain"),
      };
      const { tokens, look } = workOutTheme(seed, { lines: 0, glow: 0, quietText: at("--bg-2") });
      const drawn = { ...tokens, ...look };
      expect(leastOnSurfaces(drawn["--fg-2"] as string, drawn), base).toBeGreaterThanOrEqual(4.5);
      for (const line of ["--field-line", "--focus-line"])
        expect(leastOnSurfaces(drawn[line] as string, drawn), base).toBeGreaterThanOrEqual(3);
    }
  });
});

// Rule (docs/themes.md, "Code"): in any theme a person can save, and in Dark and Light, every code
// color reads at least 4.5:1 on the ground a change's lines are read on, on an added and a deleted
// line, and on the words that changed in one. A line's ground is mixed in Lab, as the browser's
// `color-mix(in lab, ...)` mixes it, and the changed words' tint lies see-through over that; both
// are worked out here on their own, from the spaces' published definitions. The change reader's
// journey reads the same grounds off the screen.
const CODE_SEED = 0x25960;
const CODE_COLORS = ["--code-keyword", "--code-name", "--code-value", "--code-quiet"];

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
const toHex = (rgb: number[]) =>
  `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
/** sRGB to CIE XYZ under D50 (Bradford) and back, and the white both are measured from. */
const XYZ = [
  [0.43606574, 0.38515151, 0.14307841],
  [0.22249317, 0.71688701, 0.06061981],
  [0.01392392, 0.09708128, 0.71409936],
];
const RGB = [
  [3.13413585, -1.61738613, -0.49066196],
  [-0.97879548, 1.91625436, 0.03344287],
  [0.07195539, -0.22897677, 1.40538604],
];
const D50 = [0.96429568, 1, 0.8251046];

function labOf(hex: string): number[] {
  const rgb = channels(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const [x, y, z] = XYZ.map((row, i) => {
    const t = row.reduce((sum, part, k) => sum + part * (rgb[k] as number), 0) / (D50[i] as number);
    return t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29;
  }) as [number, number, number];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** CIE Lab back to a screen color, each channel cut at the screen's own range as a browser paints it. */
function screenOf([l, a, b]: [number, number, number]): string {
  const y = (l + 16) / 116;
  const xyz = [y + a / 500, y, y - b / 200].map(
    (t, i) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29)) * (D50[i] as number),
  );
  return toHex(
    RGB.map((row) => {
      const v = row.reduce((sum, part, k) => sum + part * (xyz[k] as number), 0);
      return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    }),
  );
}

/** The least contrast of a code color on every ground a changed file draws it on. */
function leastCode(tokens: Record<string, string>) {
  const ground = tokens["--bg-1"] as string;
  const grounds = [ground];
  for (const state of [tokens["--ok"], tokens["--danger"]] as string[]) {
    const [over, under] = [labOf(state), labOf(ground)];
    const line = screenOf(
      over.map(
        (v, i) => v * CHANGED_TINT.line + (under[i] as number) * (1 - CHANGED_TINT.line),
      ) as [number, number, number],
    );
    const [word, beneath] = [channels(state), channels(line)];
    grounds.push(
      line,
      toHex(
        word.map(
          (v, i) => v * CHANGED_TINT.words + (beneath[i] as number) * (1 - CHANGED_TINT.words),
        ),
      ),
    );
  }
  return Math.min(
    ...CODE_COLORS.flatMap((name) =>
      grounds.map((under) => contrast(tokens[name] as string, under)),
    ),
  );
}

describe("code colors, in any theme", () => {
  it(`hold 4.5:1 on a change's lines, over ${CASES} seeded themes`, () => {
    const next = seededRandom(CODE_SEED);
    const bases = { dark: 0, light: 0 };
    for (let i = 0; i < CASES; i++) {
      const seed = randomSeed(next);
      const worked = workOutTheme(seed);
      if (worked.faults.length > 0) continue;
      bases[worked.base] += 1;
      expect(leastCode(worked.tokens), JSON.stringify(seed)).toBeGreaterThanOrEqual(FLOOR);
    }
    for (const count of Object.values(bases)) expect(count).toBeGreaterThan(CASES / 20);
  });

  it("hold it in every built-in theme, Dark and Light", () => {
    for (const base of ["dark", "light"] as const)
      expect(leastCode(shippedTokens(base)), base).toBeGreaterThanOrEqual(FLOOR);
    for (const [id, { seed }] of Object.entries(BUILT_IN_THEMES)) {
      expect(leastCode(workOutTheme(seed).tokens), id).toBeGreaterThanOrEqual(FLOOR);
    }
  });
});
