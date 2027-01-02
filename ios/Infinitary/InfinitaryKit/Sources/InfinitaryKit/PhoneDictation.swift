import Foundation
import Observation

/// Whether the first mate's computer writes a phone's words now (`phoneDictationViewSchema`, `src/shared/phoneDictation.ts`).
public struct PhoneDictationView: Equatable, Sendable {
    public var offered = false
    /// The speech model is on the computer; until then its first words wait for a download.
    public var modelReady = false
    /// That download's share, 0 to 1, while one runs.
    public var fraction: Double?
    public init(offered: Bool = false, modelReady: Bool = false, fraction: Double? = nil) {
        self.offered = offered; self.modelReady = modelReady; self.fraction = fraction
    }

    static func read(_ value: PhoneJSON) -> PhoneDictationView? {
        guard case .bool(let offered) = value["offered"] else { return nil }
        return PhoneDictationView(offered: offered, modelReady: value["model"]["ready"] == .bool(true), fraction: value["model"]["fraction"].numeric)
    }
}

/// What the computer answers a piece of speech with (`phoneDictationAnswerSchema`).
public enum PhoneDictationAnswer: Equatable, Sendable {
    /// Why a piece has no words; one this phone does not know reads as `failed`.
    public enum Failure: String, Sendable {
        case graphicsMemory = "graphics-memory", graphicsUnsupported = "graphics-f16", off, unable, download, failed
    }
    /// Empty words are a piece nobody spoke in.
    case words(String)
    case failed(Failure)

    static func read(_ value: PhoneJSON) -> PhoneDictationAnswer? {
        switch value["state"].text {
        case "words": value["words"].text.map { .words($0) }
        case "failed": .failed(value["why"].text.flatMap(Failure.init) ?? .failed)
        default: nil
        }
    }
}

/// A field the phone's microphone writes into.
public enum PhoneSpokenField: Hashable, Sendable {
    case reply(card: String)
    /// The comment of a note on a part of the card; `part` names what it points at.
    case note(card: String, part: String)
    case message
    case steer(task: String)

    /// A note's own target, which stands as long as the note does.
    public static func note(_ note: PhoneJSON, on card: String) -> PhoneSpokenField {
        let span = note["span"]
        let part = [note["key"].text ?? "", "\(note["start"].numeric ?? 0)", "\(span["start"].numeric ?? -1)", "\(span["end"].numeric ?? -1)"]
        return .note(card: card, part: part.joined(separator: "|"))
    }

    /// The card the field belongs to.
    public var card: String? {
        switch self {
        case .reply(let card), .note(let card, _): card
        case .message, .steer: nil
        }
    }
}

/// The sound of a recording on its way to words (docs/composer.md, "Words spoken on a phone"). Each piece is kept until
/// its words come: one is out at a time, one whose answer a lost connection took goes again, and an answer counts once,
/// by its piece's number.
struct PhoneSpokenPieces {
    struct Piece: Equatable {
        let number: Int
        let field: PhoneSpokenField
        let recording: Int
        let pcm: Data
        /// Why the computer could not write it; it goes again only once the person, or the computer, says so.
        var refused: PhoneDictationAnswer.Failure?
        /// A plain failure was tried again once on its own.
        var tried = false
    }
    struct Out: Equatable { let number: Int, pcm: Data }

    private(set) var kept: [Piece] = []
    private(set) var out: Out?
    private var numbers = 0

    mutating func keep(_ pcm: Data, for field: PhoneSpokenField, recording: Int) {
        numbers += 1
        kept.append(Piece(number: numbers, field: field, recording: recording, pcm: pcm))
    }

    /// The next piece to send: the oldest of a field none of whose pieces stands refused, and none while one is out.
    mutating func next() -> Out? {
        guard out == nil else { return nil }
        let held = Set(kept.filter { $0.refused != nil }.map(\.field))
        guard let piece = kept.first(where: { !held.contains($0.field) }) else { return nil }
        out = Out(number: piece.number, pcm: piece.pcm)
        return out
    }

    /// The field these words go into, the first time a piece is answered.
    mutating func written(_ answered: Out) -> PhoneSpokenField? {
        if out == answered { out = nil }
        guard let at = kept.firstIndex(where: { $0.number == answered.number }) else { return nil }
        return kept.remove(at: at).field
    }

    mutating func refused(_ answered: Out, _ why: PhoneDictationAnswer.Failure) {
        guard out == answered else { return }
        out = nil
        guard let at = kept.firstIndex(where: { $0.number == answered.number }) else { return }
        if why == .failed, !kept[at].tried { kept[at].tried = true } else { kept[at].refused = why }
    }

    /// No answer comes to this send any more.
    mutating func lost(_ sent: Out) { if out == sent { out = nil } }

    func waits(_ field: PhoneSpokenField) -> Bool { kept.contains { $0.field == field } }
    func refusal(_ field: PhoneSpokenField) -> PhoneDictationAnswer.Failure? { kept.first { $0.field == field && $0.refused != nil }?.refused }

    mutating func tryAgain(where chosen: (Piece) -> Bool) {
        for at in kept.indices where chosen(kept[at]) { kept[at].refused = nil; kept[at].tried = false }
    }
    mutating func drop(where chosen: (Piece) -> Bool) { kept.removeAll(where: chosen) }
}

/// What dictation asks of the home. `ReadOnlySession` answers it over the paired connection.
@MainActor public protocol PhoneDictationLink: AnyObject {
    /// The home is in reach and takes changes from this phone.
    var takesSpeech: Bool { get }
    /// The microphone opened, so the speech model gets ready.
    func startDictation() async throws
    func writeSpeech(_ pcm: Data) async throws -> PhoneDictationAnswer
    /// The text of a field the session itself keeps, as it does every open card's reply and queued notes.
    func spokenPlace(_ field: PhoneSpokenField) -> PhoneDictation.Place?
}

/// The phone's microphone for a field (docs/ios.md, "Dictation that keeps listening"): it listens while the person
/// scrolls, cuts the recording at pauses, and puts each piece's words in at the cursor. It never sends the field by
/// itself, and the field's Send waits for every piece (`waits`). The phone alone tracks the recording.
@MainActor @Observable public final class PhoneDictation {
    /// The line under a field that says why it stopped listening, or why it did not start.
    public enum Notice: Equatable, Sendable { case microphoneOff, notOpened, limit }

    /// A field's text, as its view or the session keeps it, and what its Send does.
    public struct Place {
        let read: @MainActor () -> String
        let write: @MainActor (String) -> Void
        let send: (@MainActor () -> Void)?
        public init(read: @escaping @MainActor () -> String, write: @escaping @MainActor (String) -> Void, send: (@MainActor () -> Void)? = nil) {
            self.read = read; self.write = write; self.send = send
        }
    }

    public private(set) var view = PhoneDictationView()
    /// The field that listens now, from the press on, while the microphone still opens too.
    public private(set) var listening: PhoneSpokenField?
    public private(set) var notices: [PhoneSpokenField: Notice] = [:]
    /// Words that came while neither their field nor the message box was there; they go in as one of them opens.
    private var late: [(field: PhoneSpokenField, words: String)] = []
    private(set) var pieces = PhoneSpokenPieces()
    /// The field whose Send was pressed while it listened: it goes once its last words are in.
    private(set) var sends: PhoneSpokenField?

    /// How loud the person is now, 0 to 1; read by the drawn bars on each frame, never observed.
    @ObservationIgnored public private(set) var level = 0.0
    /// Takes the microphone for a recording and gives it back: one owner at a time, with calls and cards.
    @ObservationIgnored public var owns: (@MainActor (Bool) async -> Void)?
    @ObservationIgnored weak var link: (any PhoneDictationLink)?
    /// The wait before a piece goes again on a connection that stands.
    @ObservationIgnored var again: @MainActor () async -> Void = { try? await Task.sleep(for: .seconds(1)) }
    @ObservationIgnored private var audio: (any PhoneCallAudio)?
    private var open: [PhoneSpokenField: (id: Int, place: Place)] = [:]
    @ObservationIgnored private var opened = 0
    /// Where each field's next words go, and the text that place was read in.
    @ObservationIgnored private var carets: [PhoneSpokenField: (at: Int, text: String)] = [:]
    /// The same in the message box for the field whose words went there last, once that field was gone.
    @ObservationIgnored private var stray: (field: PhoneSpokenField, at: Int, text: String)?
    @ObservationIgnored var cutter: @MainActor () -> PhoneRecordingPieces = { PhoneRecordingPieces() }
    @ObservationIgnored private var cuts = PhoneRecordingPieces()
    @ObservationIgnored private var sound: [Float] = []
    @ObservationIgnored private var recording = 0

    public init() {}

    // MARK: fields

    /// A view that keeps a field's text holds it open; the answer names this hold for `closes`.
    public func opens(_ field: PhoneSpokenField, _ place: Place) -> Int {
        opened += 1
        let hold = opened
        open[field] = (hold, place)
        let waiting = late
        late = []
        for one in waiting { put(one.words, in: one.field) }
        return hold
    }
    /// The view leaves: its field stops listening, and words still on their way go where the session keeps its text.
    public func closes(_ field: PhoneSpokenField, _ hold: Int) { if open[field]?.id == hold { leaves(field) } }
    /// The same for whoever gives the field's text to the session, before its view goes.
    public func leaves(_ field: PhoneSpokenField) {
        if listening == field { finish() }
        open[field] = nil
        if sends == field { sends = nil }
    }
    /// The card in front, if any: a field of another card stops listening and its words stay with that card.
    public func shows(card: String?) { if let on = listening?.card, on != card { finish() } }
    /// Home, its message box alone or the panel beside them goes out of sight with its drafts kept: a field there stops
    /// listening.
    public func hides(home: Bool, box: Bool, panel: Bool) {
        switch listening {
        case .reply, .note: if home { finish() }
        case .message: if home || box { finish() }
        case .steer: if panel { finish() }
        case nil: break
        }
    }
    private func place(_ field: PhoneSpokenField) -> Place? { open[field]?.place ?? link?.spokenPlace(field) }
    /// The fields that are gone while their sound still waits for its words, whose line the message box shows.
    public var adrift: [PhoneSpokenField] {
        pieces.kept.map(\.field).reduce(into: []) { if $1 != .message, !$0.contains($1), place($1) == nil { $0.append($1) } }
    }

    /// Spoken words of any field are still on their way.
    public var waits: Bool { !pieces.kept.isEmpty }
    /// Spoken words of this field are still on their way, or it listens: its Send waits.
    public func waits(_ field: PhoneSpokenField) -> Bool { listening == field || pieces.waits(field) || late.contains { $0.field == field } }
    /// The same for the card's reply and every note on it, which a choice or a reply would take along.
    public func waits(card: String) -> Bool { listening?.card == card || pieces.kept.contains { $0.field.card == card } }
    public func refusal(_ field: PhoneSpokenField) -> PhoneDictationAnswer.Failure? { pieces.refusal(field) }

    // MARK: listening

    /// Listens for `field`, putting words in at `caret`, or at the end of its text.
    public func start(_ field: PhoneSpokenField, caret: Int? = nil, audio: any PhoneCallAudio) {
        guard listening == nil else { return }
        let text = place(field)?.read() ?? ""
        let last = carets[field].map { PhoneSpokenWords.moved($0.at, from: $0.text, to: text) }
        carets[field] = (caret ?? last ?? (text as NSString).length, text)
        notices[field] = nil; sends = nil
        recording += 1
        let mine = recording
        listening = field
        cuts = cutter(); sound = []; level = 0
        self.audio = audio
        Task {
            await owns?(true)
            guard mine == recording, listening != nil else { return }
            guard await audio.allowed() else { return shut(mine, .microphoneOff) }
            guard mine == recording, listening != nil else { return }
            // The model gets ready while the microphone opens; its first piece meets any failure of this.
            Task { [link] in try? await link?.startDictation() }
            do {
                try await audio.start(hear: { self.hear($0, mine) }, lost: { self.lostSound(mine) }, played: { _ in })
            } catch { shut(mine, .notOpened) }
        }
    }

    private func hear(_ samples: [Float], _ of: Int) {
        guard of == recording, let field = listening else { return }
        level = PhoneSpeechGate.loudness(samples)
        sound += samples
        switch cuts.hear(samples) {
        case .listen: break
        case .piece: cut(for: field)
        case .limit: notices[field] = .limit; finish()
        }
    }

    private func cut(for field: PhoneSpokenField) {
        guard !sound.isEmpty else { return }
        pieces.keep(PhoneSpeechGate.pcm16(sound), for: field, recording: recording)
        sound = []
        pump()
    }

    /// A phone call or another app took the sound: what was heard is kept.
    private func lostSound(_ of: Int) { if of == recording { finish() } }

    private func shut(_ of: Int, _ why: Notice) {
        guard of == recording, let field = listening else { return }
        notices[field] = why
        close()
    }

    private func close() {
        listening = nil; level = 0; sound = []
        audio?.stop(); audio = nil
        // A recording that starts meanwhile owns the microphone again.
        Task { if listening == nil { await owns?(false) } }
    }

    /// The check, and every other ending that keeps what was heard. With `sending`, the field goes once its last words
    /// are in.
    public func finish(sending: Bool = false) {
        guard let field = listening else { return }
        cut(for: field)
        close()
        if sending, pieces.refusal(field) == nil { sends = field; sendIfWritten(field) }
    }

    /// The cross: the recording and its pieces still on their way go; words already in the field stay.
    public func cancel() {
        guard let field = listening else { return }
        let mine = recording
        close()
        pieces.drop { $0.field == field && $0.recording == mine }
        pump()
    }

    // MARK: the words

    /// The home came in reach, or its dictation came on: what waits goes again.
    public func reached() { pump() }

    func heard(_ view: PhoneDictationView) {
        let came = view.offered && !self.view.offered
        if self.view != view { self.view = view }
        // Nothing said from here on would be written, and what was said waits for the switch.
        if !view.offered { finish() }
        if came { pieces.tryAgain { $0.refused == .off || $0.refused == .unable } }
        pump()
    }

    public func tryAgain(_ field: PhoneSpokenField) { pieces.tryAgain { $0.field == field }; pump() }
    /// The person lets go of what the computer could not write; the field's other pieces go on.
    public func leaveOut(_ field: PhoneSpokenField) { pieces.drop { $0.field == field && $0.refused != nil }; pump() }
    public func dismiss(_ field: PhoneSpokenField) { notices[field] = nil }
    /// A field that is thrown away with its words, as a canceled note is, takes its speech with it.
    public func forget(_ field: PhoneSpokenField) {
        if listening == field { cancel() }
        pieces.drop { $0.field == field }
        notices[field] = nil; carets[field] = nil
        pump()
    }

    private func pump() {
        guard let link, link.takesSpeech, let out = pieces.next() else { return }
        Task {
            do {
                switch try await link.writeSpeech(out.pcm) {
                case .words(let words): if let field = pieces.written(out) { put(words, in: field) }
                case .failed(let why): refused(out, why)
                }
            } catch PhoneError.refused { refused(out, .failed) } catch {
                pieces.lost(out)
                // On a lost connection `reached` sends it again.
                guard link.takesSpeech else { return }
                await again()
            }
            pump()
        }
    }

    private func refused(_ out: PhoneSpokenPieces.Out, _ why: PhoneDictationAnswer.Failure) {
        pieces.refused(out, why)
        // A field whose words could not all be written waits for the person, never for an old press of Send.
        if let field = sends, pieces.refusal(field) != nil { sends = nil }
    }

    private func put(_ words: String, in field: PhoneSpokenField) {
        if let place = place(field) {
            let text = place.read(), caret = carets[field]
            let at = caret.map { PhoneSpokenWords.moved($0.at, from: $0.text, to: text) } ?? (text as NSString).length
            let now = PhoneSpokenWords.put(words, in: text, at: at)
            if now.text != text { place.write(now.text) }
            carets[field] = (now.caret, now.text)
        } else if !words.isEmpty {
            guard let box = place(.message) else { late.append((field, words)); return }
            let text = box.read()
            // The first words of a field that is gone start a paragraph after what the box holds, and the next follow them.
            let now = if let stray, stray.field == field {
                PhoneSpokenWords.put(words, in: text, at: PhoneSpokenWords.moved(stray.at, from: stray.text, to: text))
            } else { PhoneSpokenWords.put(words, in: text.isEmpty ? "" : text + "\n\n", at: .max) }
            box.write(now.text)
            stray = (field, now.caret, now.text)
        }
        sendIfWritten(field)
    }

    private func sendIfWritten(_ field: PhoneSpokenField) {
        guard sends == field, !waits(field) else { return }
        sends = nil
        place(field)?.send?()
    }
}
