import Foundation

/// Says when a piece of a recording ends and when the recording reaches its guard: the computer's own rule
/// (`RecordingPieces`, `src/renderer/src/voice/recordingPieces.ts`), with shorter pieces, since a phone sends each one
/// whole over its connection (docs/composer.md, "Words spoken on a phone").
public struct PhoneRecordingPieces {
    public enum Verdict: Equatable, Sendable { case listen, piece, limit }

    /// From this far into a piece it ends at the first pause; one with no pause ends at `longest`.
    let pauseFrom: Int, longest: Int
    /// A recording left on by mistake ends here.
    public static let limitMinutes = 20
    static let limit = limitMinutes * 60 * PhoneContract.callAudioInRate
    /// A pause: this long with every stretch quieter than `quiet`.
    static let pause = PhoneContract.callAudioInRate * 150 / 1000, quiet = 0.01

    private var inPiece = 0, inRecording = 0, quietRun = 0

    public init() { self.init(pauseFrom: 20 * PhoneContract.callAudioInRate, longest: 30 * PhoneContract.callAudioInRate) }
    init(pauseFrom: Int, longest: Int) { self.pauseFrom = pauseFrom; self.longest = longest }

    /// Counts one stretch of the microphone, which is the last of the piece it ends.
    public mutating func hear(_ samples: [Float]) -> Verdict {
        inPiece += samples.count
        inRecording += samples.count
        if inRecording >= Self.limit { return .limit }
        quietRun = Self.loudness(samples) < Self.quiet ? quietRun + samples.count : 0
        let paused = inPiece >= pauseFrom && quietRun >= Self.pause
        guard paused || inPiece >= longest else { return .listen }
        inPiece = 0; quietRun = 0
        return .piece
    }

    private static func loudness(_ samples: [Float]) -> Double {
        guard !samples.isEmpty else { return 0 }
        return (samples.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(samples.count)).squareRoot()
    }
}

/// Where spoken words go in a field's text, in UTF-16 units as every computer counts them.
public enum PhoneSpokenWords {
    private static let opening = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "([{"))
    private static let closing = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".,;:!?)]}"))

    /// The computer's spacing (`insertVoiceTranscript`, `src/renderer/src/voice/voiceInput.ts`), and the caret after the words.
    public static func put(_ spoken: String, in text: String, at caret: Int) -> (text: String, caret: Int) {
        let whole = text as NSString
        var at = min(max(0, caret), whole.length)
        // A caret inside a character, as after another screen changed the words, goes before it.
        if at < whole.length { at = whole.rangeOfComposedCharacterSequence(at: at).location }
        let words = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return (text, at) }
        let before = whole.substring(to: at), after = whole.substring(from: at)
        let lead = before.unicodeScalars.last.map { !opening.contains($0) } ?? false ? " " : ""
        let trail = after.unicodeScalars.first.map { closing.contains($0) } ?? false ? "" : " "
        let put = lead + words + trail
        return (before + put + after, at + (put as NSString).length)
    }

    /// Where a caret stands once the words around it changed from `old` to `new`: text put in or taken out before it
    /// moves it, and one inside what changed goes to the change's end.
    public static func moved(_ caret: Int, from old: String, to new: String) -> Int {
        guard old != new else { return caret }
        let was = Array(old.utf16), now = Array(new.utf16)
        let least = min(was.count, now.count)
        var head = 0
        while head < least, was[head] == now[head] { head += 1 }
        if caret <= head { return caret }
        var tail = 0
        while tail < least - head, was[was.count - 1 - tail] == now[now.count - 1 - tail] { tail += 1 }
        return caret >= was.count - tail ? caret + now.count - was.count : now.count - tail
    }
}
