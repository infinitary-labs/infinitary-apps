import { describe, expect, it } from "vitest";
import { commentOnly } from "../scripts/source-comments.ts";

// INF-17036 (the captain's "we have way too many phone checks queued for our own mac runners"): an edit that changes only
// comments in a Swift or Kotlin app file builds the same app and tests, so the phone and Android choosers count it as
// reaching no part. Every excerpt is the project's own code; the comment-only pairs are main's commit e51047cff78, which
// requested six phone Mac jobs and 22 Android jobs before this fix.

const SWIFT = "ios/Infinitary/InfinitaryApp/CardWebView.swift";
const KOTLIN = "android/kit/src/main/kotlin/com/getinfinitary/kit/PhoneCardReads.kt";

const liveReadsBefore = String.raw`        granted = Self.liveReads(card, part: part)
    }

    /// INF-5531 piece 2: the live reads and views the body's own script may subscribe to now, as the Mac grants them
    /// (docs/ui-plugins.md, "A card's reads"): the ones the card's crewmate declared, only while the card is open, and none
    /// to a past card, a fact strip or a cover, as on the Mac. An empty object grants nothing.
    static func liveReads(_ card: PhoneCard, part: Part) -> PhoneJSON {
        guard part == .body, !card.isPast, card.value["ended"] == .null else { return .object([:]) }
`;
const liveReadsAfter = String.raw`        granted = Self.liveReads(card, part: part)
    }

    /// INF-5531 piece 2: the live reads and views the body's own script may subscribe to now, as the Mac grants them
    /// (docs/ui-plugins.md, "A card's reads"): the ones the card's author, the crewmate or the first mate, declared, only
    /// while the card is open, and none to a past card, a fact strip or a cover, as on the Mac. An empty object grants
    /// nothing.
    static func liveReads(_ card: PhoneCard, part: Part) -> PhoneJSON {
        guard part == .body, !card.isPast, card.value["ended"] == .null else { return .object([:]) }
`;

const cardReadsBefore = String.raw`/**
 * What a card's own script may read live (docs/ui-plugins.md, "A card's reads"; docs/android.md, "Home"), the iPhone's
 * ${"`"}CardWebHost.liveReads${"`"} and its ${"`"}ask${"`"}: the reads and views the card's crewmate declared, only while the card is neither
 * past nor ended and never in a cover, and an ask only on a read's channel. The page holds the grant per read and view;
 * native code holds it to reads.
 */
object PhoneCardReads {
    fun granted(card: PhoneCard, cover: Boolean): JsonObject {
        if (cover || card.isPast || !card.value["ended"].isNull) return JsonObject(emptyMap())
`;
const cardReadsAfter = String.raw`/**
 * What a card's own script may read live (docs/ui-plugins.md, "A card's reads"; docs/android.md, "Home"), the iPhone's
 * ${"`"}CardWebHost.liveReads${"`"} and its ${"`"}ask${"`"}: the reads and views the card's author, the crewmate or the first mate, declared,
 * only while the card is neither past nor ended and never in a cover, and an ask only on a read's channel. The page holds
 * the grant per read and view; native code holds it to reads.
 */
object PhoneCardReads {
    fun granted(card: PhoneCard, cover: Boolean): JsonObject {
        if (cover || card.isPast || !card.value["ended"].isNull) return JsonObject(emptyMap())
`;

describe("commentOnly", () => {
  it("counts main's comment rewording in a Swift and a Kotlin file as comments only", () => {
    expect(commentOnly(SWIFT, liveReadsBefore, liveReadsAfter)).toBe(true);
    expect(commentOnly(KOTLIN, cardReadsBefore, cardReadsAfter)).toBe(true);
  });

  it("counts the same rewording with a code edit beside it as code", () => {
    const edited = liveReadsAfter.replace("{ return .object([:]) }", "{ return .null }");
    expect(commentOnly(SWIFT, liveReadsBefore, edited)).toBe(false);
    const kotlin = cardReadsAfter.replace("cover || card.isPast", "card.isPast");
    expect(commentOnly(KOTLIN, cardReadsBefore, kotlin)).toBe(false);
  });

  it("counts a trailing comment's edit, a removed comment line and an added blank line as comments only", () => {
    const line =
      '        guard part == .body, !card.isPast, card.value["ended"] == .null else { return .object([:]) }';
    expect(
      commentOnly(SWIFT, `${line} // a past card\n`, `${line} // a past or ended card\n`),
    ).toBe(true);
    expect(
      commentOnly(SWIFT, liveReadsBefore, liveReadsBefore.replace(/^ *\/\/\/.*\n/gm, "\n\n")),
    ).toBe(true);
  });

  it("reads `//` inside a Swift string as the string's, so an edit after it on the line is code", () => {
    // ios/Infinitary/InfinitaryApp/CardMediaView.swift
    const line = `        let asset = AVURLAsset(url: URL(string: "infinitary-recording://local/clip.mp4")!, options: [\n`;
    expect(
      commentOnly(
        "ios/Infinitary/InfinitaryApp/CardMediaView.swift",
        line,
        line.replace("options:", "settings:"),
      ),
    ).toBe(false);
    expect(
      commentOnly(
        "ios/Infinitary/InfinitaryApp/CardMediaView.swift",
        line,
        line.replace("local/clip", "local/clip2"),
      ),
    ).toBe(false);
  });

  it("reads a Swift interpolation's own strings, so an edit after them is code", () => {
    // ios/Infinitary/InfinitaryApp/CardWebView.swift
    const line = String.raw`        view?.evaluateJavaScript("window.phoneCard?.theme('\(theme == "dark" ? "dark" : "light")', \(PhoneDrawnTheme.script(colorTheme)))",
                                 completionHandler: nil)
`;
    expect(
      commentOnly(SWIFT, line, line.replace("completionHandler: nil", "completionHandler: done")),
    ).toBe(false);
    expect(commentOnly(SWIFT, line, line.replace(`"light"`, `"dim"`))).toBe(false);
  });

  it("counts a changed indentation inside a Swift multi-line string as code", () => {
    const text = `let page = """\n    <html>\n    </html>\n    """\n`;
    expect(commentOnly(SWIFT, text, text.replace("    <html>", "      <html>"))).toBe(false);
  });

  it("reads a Kotlin character literal holding a quote, so an edit after it is code", () => {
    // android/kit/src/main/kotlin/com/getinfinitary/kit/PhoneWords.kt
    const line = `        val end = body.indexOf('"', start).takeIf { it >= 0 } ?: return text // the closing quote\n`;
    const path = "android/kit/src/main/kotlin/com/getinfinitary/kit/PhoneWords.kt";
    expect(commentOnly(path, line, line.replace("?: return text", "?: return body"))).toBe(false);
    expect(
      commentOnly(path, line, line.replace("the closing quote", "the quote that closes it")),
    ).toBe(true);
  });

  it("reads a Kotlin template's own strings, so an edit inside one is code", () => {
    // android/app/src/androidTest/kotlin/com/getinfinitary/app/journeys/CallJourney.kt
    const line = `            Log.i("CallJourney", "The sound counted as open once the output had played \${played ?: "an unknown number of"} frames")\n`;
    const path = "android/app/src/androidTest/kotlin/com/getinfinitary/app/journeys/CallJourney.kt";
    expect(
      commentOnly(path, line, line.replace("an unknown number of", "no known number of")),
    ).toBe(false);
    expect(
      commentOnly(path, line, line.replace('frames")', "frames\") // the output's count")),
    ).toBe(true);
  });

  it("counts a missing side, an unclosed comment, Package.swift and other files as code", () => {
    expect(commentOnly(SWIFT, undefined, liveReadsAfter)).toBe(false);
    expect(commentOnly(SWIFT, liveReadsBefore, undefined)).toBe(false);
    expect(commentOnly(SWIFT, `${liveReadsBefore}/* open`, `${liveReadsAfter}/* open`)).toBe(false);
    const manifest = "// swift-tools-version:5.9\nimport PackageDescription\n";
    expect(
      commentOnly(
        "ios/Infinitary/InfinitaryKit/Package.swift",
        manifest,
        manifest.replace("5.9", "6.0"),
      ),
    ).toBe(false);
    expect(
      commentOnly("ios/Infinitary/InfinitaryApp/Info.plist", "<!-- a -->\n", "<!-- b -->\n"),
    ).toBe(false);
  });
});
