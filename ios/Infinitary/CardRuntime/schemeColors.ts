import type { FrameTheme } from "../../../src/shared/plugins/frameDocument";

/**
 * `light-dark()` for a web view that has none (Chromium before 123; `ANDROID_WEBVIEW_TARGET` is 120). The Android build
 * rewrites each one it finds in what the lines page carries, `light-dark(X, Y)` to `var(--inf-when-light, X)
 * var(--inf-when-dark, Y)` (`withoutLightDark`), and the page sets the two switches with its theme. A switch that is
 * `initial` leaves its color standing as the fallback; an empty one leaves nothing, so exactly one color remains, in
 * every place the two stood.
 */
export const WHEN_LIGHT = "--inf-when-light";
export const WHEN_DARK = "--inf-when-dark";
/** Never set: a declaration that comes to it draws nothing, as one whose `light-dark()` comes to `inherit` does. */
export const NOTHING = "--inf-nothing";

/** The switches for a theme, as a rule's declarations. */
export function schemeSwitches(theme: FrameTheme): string {
  const [stands, gone] = theme === "light" ? [WHEN_LIGHT, WHEN_DARK] : [WHEN_DARK, WHEN_LIGHT];
  return `${stands}: initial; ${gone}: ;`;
}
