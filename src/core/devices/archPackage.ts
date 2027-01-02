import { packageVersionsMatch, UBUNTU_PACKAGE_BIN } from "./ubuntuPackage";

/**
 * A computer added by its address where Infinitary's Arch package is
 * installed (docs/devices.md, "The Arch package"). Its recipe installs the
 * Ubuntu package's own program at the same path, so the work joins, starts
 * and restarts from it the way it does on Ubuntu. Only the person there can
 * install or update it, so a version other than this computer's is refused
 * with what to run there, and no AppImage is sent beside it. Work that keeps
 * an AppImage stays on it.
 */

/** What each package writes beside its program: its kind, and its channel and version. */
export const PACKAGE_TYPE_FILE = "/opt/infinitary/resources/package-type";
export const PACKAGE_CHANNEL_FILE = "/opt/infinitary/resources/update-channel.json";

/** Holds on Arch and the systems built on it, whatever they call themselves. */
// i18n-exempt: shell lines run on the other computer, never shown
const ARCH_INSTALLED = `[ -x ${UBUNTU_PACKAGE_BIN} ] && [ "$(cat ${PACKAGE_TYPE_FILE} 2>/dev/null)" = arch ]`;

/** The work folder `D` records an AppImage as the copy its work runs from. */
// i18n-exempt: shell lines run on the other computer, never shown
export const RECORDS_APPIMAGE = String.raw`grep -Eq '"app"[[:space:]]*:[[:space:]]*"[^"]*\.AppImage"' "$D/installed.json" 2>/dev/null`;

/** Look lines: `infinitary:archpkg=` and the installed version, where the Arch package is installed. */
// i18n-exempt: shell lines run on the other computer, never shown
export const ARCH_PROBE_LINES: readonly string[] = [
  `if ${ARCH_INSTALLED}; then`,
  String.raw`  printf 'infinitary:archpkg=%s\n' "$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' ${PACKAGE_CHANNEL_FILE} 2>/dev/null | head -n 1)"`,
  "fi",
];

/**
 * After `UBUNTU_KEPT_LINES`: the Arch package's program for a joined work
 * folder whose work runs from no AppImage, over a file an earlier setup left.
 */
// i18n-exempt: shell lines run on the other computer, never shown
export const ARCH_KEPT_LINES: readonly string[] = [
  `if [ -f "$D/home.json" ] && ${ARCH_INSTALLED}; then`,
  `  if [ -z "$B" ] || ! ${RECORDS_APPIMAGE}; then B=${UBUNTU_PACKAGE_BIN}; X="$B"; fi`,
  "fi",
];

/**
 * What the Arch package there means for an add or an update from a computer
 * at `appVersion`: its facts as `RemoteLoginUbuntu` reads them when it is this
 * version, `by-hand` when the person there has to update it first, or null
 * where it is not installed or the work keeps an AppImage.
 */
export function archPackageUse<L extends { archPkg?: string; keptAppImage?: boolean }>(
  look: L,
  appVersion: string,
): (L & { pkg: string }) | "by-hand" | null {
  if (look.archPkg === undefined || look.keptAppImage) return null;
  return packageVersionsMatch(look.archPkg, appVersion)
    ? { ...look, pkg: look.archPkg }
    : "by-hand";
}
