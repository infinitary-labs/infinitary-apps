import type { Session } from "electron";
import { describe, expect, it } from "vitest";
import { configurePermissions, type DevicesAllowed, isAllowedPermission } from "./permissions";

const options = {
  devServerUrl: "http://localhost:5573/",
  bundledRendererFile: "/app/out/renderer/index.html",
};

describe("isAllowedPermission", () => {
  it("allows media for our own renderer only", () => {
    expect(isAllowedPermission("media", "http://localhost:5573/", options)).toBe(true);
    expect(isAllowedPermission("media", "file:///app/out/renderer/index.html", options)).toBe(true);
  });

  it("denies media while dictation is off without disabling clipboard writes", () => {
    expect(isAllowedPermission("media", "http://localhost:5573/", options, false)).toBe(false);
    expect(
      isAllowedPermission("clipboard-sanitized-write", "http://localhost:5573/", options, false),
    ).toBe(true);
  });

  // The approved plan for a card's camera and microphone: video only for the
  // app's own page during an allowed capture, checked by the device asked for.
  it("opens a camera only during a card's capture, and never on an ask that names no device", () => {
    const own = "http://localhost:5573/";
    const media = (camera: boolean, asked: ("audio" | "video" | "unknown")[], source = own) =>
      isAllowedPermission("media", source, options, true, camera, asked);
    expect(media(false, ["video"])).toBe(false);
    expect(media(false, ["audio", "video"])).toBe(false);
    expect(media(true, ["video"])).toBe(true);
    expect(media(true, ["audio", "video"])).toBe(true);
    expect(media(true, [])).toBe(false);
    for (const source of ["app-frame://card/body", "about:srcdoc", "https://example.com/"])
      expect(media(true, ["video"], source)).toBe(false);
  });

  it("denies media for foreign sources", () => {
    expect(isAllowedPermission("media", "https://example.com/", options)).toBe(false);
    expect(isAllowedPermission("media", undefined, options)).toBe(false);
  });

  it("allows clipboard writes only for our own renderer, never a card or foreign document", () => {
    expect(
      isAllowedPermission("clipboard-sanitized-write", "http://localhost:5573/", options),
    ).toBe(true);
    expect(
      isAllowedPermission(
        "clipboard-sanitized-write",
        "file:///app/out/renderer/index.html",
        options,
      ),
    ).toBe(true);
    for (const source of [
      undefined,
      "https://example.com/",
      "about:srcdoc",
      "app-frame://card/body",
      "file:///app/out/renderer/other.html",
    ]) {
      expect(isAllowedPermission("clipboard-sanitized-write", source, options)).toBe(false);
    }
  });

  // The approved font plan (INF-3982, direction B): Settings lists the
  // installed fonts, and no card, panel or page may read that list.
  it("lets only our own renderer list the installed fonts", () => {
    expect(isAllowedPermission("local-fonts", "http://localhost:5573/", options)).toBe(true);
    expect(isAllowedPermission("local-fonts", "file:///app/out/renderer/index.html", options)).toBe(
      true,
    );
    for (const source of [
      undefined,
      "https://example.com/",
      "about:srcdoc",
      "app-frame://card/body",
    ])
      expect(isAllowedPermission("local-fonts", source, options)).toBe(false);
  });

  it("denies every other permission, including clipboard reads, even for our renderer", () => {
    for (const permission of [
      "geolocation",
      "notifications",
      "clipboard-read",
      "deprecated-sync-clipboard-read",
      "camera",
      "usb",
    ]) {
      for (const source of ["http://localhost:5573/", "file:///app/out/renderer/index.html"]) {
        expect(isAllowedPermission(permission, source, options)).toBe(false);
      }
    }
  });
});

// Issue 3512: "I can choose a microphone", with dictation off as with it on.
describe("configurePermissions", () => {
  type Check = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
  type Request = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;
  const own = "file:///app/out/renderer/index.html";

  /** What the page at `source` may read and open, asked as Electron 43 asks it. */
  function mayWhile(allowed: DevicesAllowed) {
    let check: Check | undefined;
    let request: Request | undefined;
    configurePermissions(
      {
        setPermissionCheckHandler: (handler: Check) => (check = handler),
        setPermissionRequestHandler: (handler: Request) => (request = handler),
      } as unknown as Session,
      options,
      () => allowed,
    );
    const contents = {} as Parameters<Request>[0];
    return {
      readNames: (source: string, mediaType: "audio" | "video") =>
        check?.(null, "media", source, {
          isMainFrame: true,
          requestingUrl: source,
          mediaType,
        } as Parameters<Check>[3]),
      open: (source: string) => {
        let answer: boolean | undefined;
        request?.(contents, "media", (granted) => (answer = granted), {
          isMainFrame: true,
          requestingUrl: source,
          mediaTypes: ["audio"],
        } as Parameters<Request>[3]);
        return answer;
      },
    };
  }

  it("lets our own page read the microphones' names while it may open none", () => {
    const may = mayWhile({ microphone: false, camera: false });
    expect(may.readNames(own, "audio")).toBe(true);
    expect(may.open(own)).toBe(false);
    expect(may.readNames(own, "video")).toBe(false);
    for (const source of ["app-frame://card/body", "about:srcdoc", "https://example.com/"])
      expect(may.readNames(source, "audio")).toBe(false);
  });

  it("opens a microphone for our own page alone once one is allowed", () => {
    const may = mayWhile({ microphone: true, camera: false });
    expect(may.open(own)).toBe(true);
    expect(may.open("https://example.com/")).toBe(false);
  });
});
