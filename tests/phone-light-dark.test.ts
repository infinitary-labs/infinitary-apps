import { expect, it } from "vitest";
import { NOTHING, WHEN_DARK, WHEN_LIGHT } from "../ios/Infinitary/CardRuntime/schemeColors";
import { withoutLightDark } from "../scripts/phone-light-dark";
import { lightDarkForms } from "./helpers/lightDarkForms";
import { phoneFile } from "./helpers/phoneFiles";

/** Where the bracket opened before `from` closes, and the one comma at its own level. */
function read(text: string, from: number): { comma: number; end: number } {
  let depth = 1;
  let comma = -1;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1;
    if (text[at] === ")") depth -= 1;
    if (text[at] === "," && depth === 1 && comma < 0) comma = at;
    if (depth === 0) return { comma, end: at };
  }
  throw new Error("Never closed");
}

/** `text` as a theme draws it, its innermost pair first: the arm `light-dark()` would take. */
function asked(text: string, dark: boolean): string {
  let rest = text;
  for (let at = rest.lastIndexOf("light-dark("); at >= 0; at = rest.lastIndexOf("light-dark(")) {
    const { comma, end } = read(rest, at + 11);
    const arm = dark ? rest.slice(comma + 1, end) : rest.slice(at + 11, comma);
    rest = rest.slice(0, at) + arm.trim() + rest.slice(end + 1);
  }
  // No color: the browser's check says what such a declaration draws.
  return rest.replace(/(?<![\w-])inherit(?![\w-])/g, `var(${NOTHING})`);
}

/** The same of the rewritten text: the switch that is `initial` leaves its color, the empty one nothing. */
function drawn(text: string, dark: boolean): string {
  let rest = text;
  for (;;) {
    const at = Math.max(
      rest.lastIndexOf(`var(${WHEN_LIGHT},`),
      rest.lastIndexOf(`var(${WHEN_DARK},`),
    );
    if (at < 0) return rest;
    const own = rest.startsWith(`var(${WHEN_DARK},`, at) === dark;
    const { comma, end } = read(rest, at + 4);
    const color = own ? rest.slice(comma + 1, end).trim() : "";
    rest = rest.slice(0, at) + color + rest.slice(end + 1);
  }
}

/** Spaces never change one of these colors. */
const even = (text: string) => text.replace(/\s+/g, "");

// Formal verification, a bounded check: in a web view with no light-dark(), each color of the page that draws a change's
// lines is the one light-dark() gives, in Light and in Dark. Tried: every light-dark() the shipped page holds, and every form of
// tests/helpers/lightDarkForms.ts.
// tests/browser/phone-light-dark.test.ts has the browser say the two draw the same colors.
it("keeps every color of the lines page where the web view has no light-dark()", () => {
  const code = phoneFile("ios/Infinitary/InfinitaryApp/CardAssets/ChangeLines.generated.js");
  const calls: string[] = [];
  for (let at = code.indexOf("light-dark("); at >= 0; ) {
    const { end } = read(code, at + 11);
    if (end > at + 11) calls.push(code.slice(at, end + 1));
    at = code.indexOf("light-dark(", end);
  }
  expect(calls.length).toBeGreaterThan(20);
  for (const call of [...calls, ...lightDarkForms()]) {
    const made = withoutLightDark(call);
    for (const dark of [false, true])
      expect(even(drawn(made, dark)), call).toBe(even(asked(call, dark)));
  }
  const android = phoneFile("android/app/src/main/assets/cards/ChangeLines.generated.js");
  expect(android.match(/light-dark\((?!\))/g)).toBeNull();
});
