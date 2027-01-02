import { expect, test } from "vitest";
import { schemeSwitches } from "../../ios/Infinitary/CardRuntime/schemeColors";
import { withoutLightDark } from "../../scripts/phone-light-dark";
import { lightDarkForms } from "../helpers/lightDarkForms";

// Formal verification, a bounded check beside tests/phone-light-dark.test.ts: in a web view with no light-dark(), each
// color of the page that draws a change's lines is the one light-dark() gives, in Light and in Dark. This browser has
// light-dark(), so it draws each form both ways and says whether the two are one color.
test("the colors an older web view draws are the ones light-dark() gives", () => {
  const forms = lightDarkForms();
  const view = document.createElement("div");
  view.style.setProperty("--given", "rgb(200, 100, 50)");
  // What `inherit` would take from it, as a word takes a changed line's tint.
  view.style.color = "rgb(1, 2, 3)";
  view.style.backgroundColor = "rgba(4, 5, 6, 0.1)";
  for (const form of forms)
    for (const color of [form, withoutLightDark(form)]) {
      const drawn = document.createElement("i");
      drawn.style.setProperty("color", color);
      drawn.style.setProperty("background-color", color);
      view.append(drawn);
    }
  document.body.append(view);
  const seen = new Set<string>();
  for (const theme of ["light", "dark"] as const) {
    view.style.colorScheme = theme;
    const switches = document.createElement("style");
    switches.textContent = `:root { ${schemeSwitches(theme)} }`;
    document.head.append(switches);
    const colors = [...view.children].map((each) => {
      const { color, backgroundColor } = getComputedStyle(each);
      return `${color} on ${backgroundColor}`;
    });
    for (const [place, form] of forms.entries()) {
      expect(colors[place * 2 + 1], `${form} in ${theme}`).toBe(colors[place * 2]);
      seen.add(colors[place * 2] ?? "");
    }
    switches.remove();
  }
  // Colors that were all one would say nothing.
  expect(seen.size).toBeGreaterThan(10);
  view.remove();
});
