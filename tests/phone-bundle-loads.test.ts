import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type PhoneBinaryReading,
  phoneBundleLoadGaps,
  phoneDroppedLibraryLoads,
} from "../scripts/phone-bundle-loads";

// Outside issue #1308: the iPhone app and its widget closed at launch on iOS 18, since each required
// @rpath/libswiftCompatibilitySpan.dylib and searched only /usr/lib/swift, never the bundle's own copy.
// The readings are `otool -l` of the Release iPhone build (Xcode 27.1, unsigned), cut to its dylib and runpath load
// commands: "unfixed" from the project before the runpath setting, "fixed" after it.
const FIXTURES = join(__dirname, "fixtures", "phone-bundle-loads");
const reading = (state: "unfixed" | "fixed", part: "app" | "widget"): PhoneBinaryReading => ({
  binary: part === "app" ? "Infinitary" : "PlugIns/InfinitaryWidget.appex/InfinitaryWidget",
  loadCommands: readFileSync(join(FIXTURES, `${state}-${part}.txt`), "utf8"),
});
// The built bundle's Frameworks folder holds this one file, Xcode's copy of the library.
const BUNDLED = "Frameworks/libswiftCompatibilitySpan.dylib";
const inBuiltBundle = (path: string) => path === BUNDLED;

describe("a phone bundle's required @rpath loads", () => {
  it("names the app and the widget when their only runpath is the system's /usr/lib/swift", () => {
    expect(
      phoneBundleLoadGaps([reading("unfixed", "app"), reading("unfixed", "widget")], inBuiltBundle),
    ).toEqual([
      "Infinitary requires @rpath/libswiftCompatibilitySpan.dylib, but its runpaths (/usr/lib/swift) reach no file in the bundle",
      "PlugIns/InfinitaryWidget.appex/InfinitaryWidget requires @rpath/libswiftCompatibilitySpan.dylib, but its runpaths " +
        "(/usr/lib/swift) reach no file in the bundle",
    ]);
  });

  it("passes once the app searches @executable_path/Frameworks and the widget @executable_path/../../Frameworks", () => {
    expect(
      phoneBundleLoadGaps([reading("fixed", "app"), reading("fixed", "widget")], inBuiltBundle),
    ).toEqual([]);
  });

  it("still fails when those runpaths reach a Frameworks folder that lacks the library", () => {
    expect(
      phoneBundleLoadGaps([reading("fixed", "app"), reading("fixed", "widget")], () => false),
    ).toEqual([
      "Infinitary requires @rpath/libswiftCompatibilitySpan.dylib, but its runpaths (/usr/lib/swift, @executable_path/Frameworks) " +
        "reach no file in the bundle",
      "PlugIns/InfinitaryWidget.appex/InfinitaryWidget requires @rpath/libswiftCompatibilitySpan.dylib, but its runpaths " +
        "(/usr/lib/swift, @executable_path/Frameworks, @executable_path/../../Frameworks) reach no file in the bundle",
    ]);
  });
});

// Outside issue #1904: the app still closed at launch on iOS 18.4 and later iOS 18 releases (an iPad Air on iPadOS
// 18.7.8), since it required /usr/lib/swift/libswiftWebKit.dylib, which those releases no longer hold. The "fixed"
// readings above are the Release build before that change; the widget and the notification part never required it.
// "webkit-fixed-app" is that app reading without the one load command the change removes: a test app built for iOS 18.0
// that calls WebKit's Objective-C method instead of the Swift overload differs from the overload's build only there.
describe("a phone bundle's required system libraries", () => {
  const notifications: PhoneBinaryReading = {
    binary: "PlugIns/InfinitaryNotifications.appex/InfinitaryNotifications",
    loadCommands: readFileSync(join(FIXTURES, "fixed-notifications.txt"), "utf8"),
  };

  it("names the app when it requires WebKit's Swift library", () => {
    expect(
      phoneDroppedLibraryLoads([
        reading("fixed", "app"),
        reading("fixed", "widget"),
        notifications,
      ]),
    ).toEqual([
      "Infinitary requires /usr/lib/swift/libswiftWebKit.dylib, which iOS 18.4 and later iOS 18 releases do not hold",
    ]);
  });

  it("passes once the app no longer requires it", () => {
    const app: PhoneBinaryReading = {
      binary: "Infinitary",
      loadCommands: readFileSync(join(FIXTURES, "webkit-fixed-app.txt"), "utf8"),
    };
    expect(phoneDroppedLibraryLoads([app, reading("fixed", "widget"), notifications])).toEqual([]);
  });
});
