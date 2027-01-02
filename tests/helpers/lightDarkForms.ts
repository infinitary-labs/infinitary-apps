const PLAIN = [
  "#123456",
  "rgb(10, 20, 30)",
  "var(--given)",
  "var(--absent, #abcdef)",
  "transparent",
];

/** Every pair of two of `arms`. */
const pairs = (arms: readonly string[]) =>
  arms.flatMap((light) => arms.map((dark) => `light-dark(${light}, ${dark})`));

/** What a color can be around a pair, in the shapes the lines page's styles use. */
const AROUND = [
  (pair: string) => pair,
  (pair: string) => `color-mix(in lab, ${pair} 40%, #ffffff)`,
  (pair: string) => `var(--absent, ${pair})`,
];

/** A pair that comes to `inherit`, as Diffs writes the ground under each word: no color at all, whatever lies behind. */
const INHERITED = [
  "light-dark(inherit, inherit)",
  "light-dark(var(--absent, inherit), var(--absent, inherit))",
];

/**
 * `light-dark()` in every form the two checks of its rewriting try: each pair of plain colors, each pair with a pair in
 * either arm, each that comes to `inherit`, and each of those inside a mix or a variable's fallback. `--given` is a
 * color the view sets.
 */
export function lightDarkForms(): string[] {
  const inner = pairs(PLAIN.slice(0, 3)).flatMap((pair) => AROUND.map((around) => around(pair)));
  const nested = inner.flatMap((pair) => [
    `light-dark(${pair}, ${PLAIN[0]})`,
    `light-dark(${PLAIN[1]}, ${pair})`,
    `light-dark(${pair}, ${inner[4]})`,
  ]);
  return [...pairs(PLAIN), ...nested, ...INHERITED].flatMap((pair) =>
    AROUND.map((around) => around(pair)),
  );
}
