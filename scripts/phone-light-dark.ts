import { NOTHING, WHEN_DARK, WHEN_LIGHT } from "../ios/Infinitary/CardRuntime/schemeColors.ts";

const CALL = "light-dark(";

/** A `light-dark(` with something in it: an empty pair is only the function's name in some code's words. */
const CALLED = /light-dark\((?!\))/;

/** A word that is a property's whole value or nothing: inside `light-dark()` it makes the declaration draw nothing. */
const INHERIT = /(?<![\w-])inherit(?![\w-])/g;

/**
 * Every `light-dark()` of some code rewritten, however deep one sits in another, in a color's own arguments or beside
 * a template's `${}`. It throws for one it cannot read, so the build stops instead of shipping a color that draws nothing.
 */
export function withoutLightDark(code: string): string {
  let rest = code;
  let done = "";
  for (let at = rest.search(CALLED); at >= 0; at = rest.search(CALLED)) {
    const from = at + CALL.length;
    let depth = 0;
    let comma = -1;
    let end = from;
    for (; end < rest.length; end += 1) {
      const letter = rest[end];
      if (letter === "(") depth += 1;
      else if (letter === ")") {
        if (depth === 0) break;
        depth -= 1;
      } else if (letter === "," && depth === 0) {
        if (comma >= 0) throw new Error(`A light-dark() with three colors: ${rest.slice(at, at + 120)}`);
        comma = end;
      }
    }
    if (comma < 0 || end === rest.length) throw new Error(`A light-dark() that cannot be read: ${rest.slice(at, at + 120)}`);
    const arms = [rest.slice(from, comma), rest.slice(comma + 1, end)];
    // Alone in its variable, `inherit` would work again and draw the color behind once more.
    if (arms[0]!.search(INHERIT) < 0 !== arms[1]!.search(INHERIT) < 0)
      throw new Error(`A light-dark() with inherit in one color alone: ${rest.slice(at, at + 120)}`);
    const [light, dark] = arms.map((arm) => withoutLightDark(arm.trim().replace(INHERIT, `var(${NOTHING})`)));
    done += `${rest.slice(0, at)}var(${WHEN_LIGHT}, ${light}) var(${WHEN_DARK}, ${dark})`;
    rest = rest.slice(end + 1);
  }
  return done + rest;
}
