import Foundation
import Testing
@testable import InfinitaryKit

/// Outside request #3449: answers spoken on a phone lost words and said things twice. Each piece of a recording gives its
/// words once and in order, and Send waits for them all (docs/ios.md, "Dictation that keeps listening").
@MainActor @Suite struct PhoneDictationTests {
    final class Sound: PhoneCallAudio {
        var allows = true, opens = true, stops = 0
        var hear: (@MainActor ([Float]) -> Void)?
        var lost: (@MainActor () -> Void)?
        func allowed() async -> Bool { allows }
        func start(hear: @escaping @MainActor ([Float]) -> Void, lost: @escaping @MainActor () -> Void,
                   played: @escaping @MainActor (PhoneCallOutput) -> Void) async throws {
            guard opens else { throw PhoneError.unavailable }
            self.hear = hear; self.lost = lost
        }
        func play(_ pcm: Data, reply: String?) {}
        func played(_ reply: String) -> PhoneCallPlayed? { nil }
        func cut() {}
        func stop() { stops += 1 }
        var speaking: Bool { false }
        var level: Double { 0 }
    }

    /// The computer: it holds each piece until the test answers it.
    final class Home: PhoneDictationLink {
        var takesSpeech = true, starts = 0
        var asked: [(pcm: Data, answer: CheckedContinuation<PhoneDictationAnswer, Error>)] = []
        var kept: [PhoneSpokenField: String] = [:]
        func startDictation() async throws { starts += 1 }
        func writeSpeech(_ pcm: Data) async throws -> PhoneDictationAnswer {
            try await withCheckedThrowingContinuation { asked.append((pcm, $0)) }
        }
        func spokenPlace(_ field: PhoneSpokenField) -> PhoneDictation.Place? {
            kept[field] == nil ? nil : PhoneDictation.Place(read: { self.kept[field] ?? "" }, write: { self.kept[field] = $0 })
        }
    }

    @MainActor final class Bench {
        let dictation = PhoneDictation(), home = Home(), sound = Sound()
        var text = "", sent: [String] = []
        private var woken = 0
        private var resting: [CheckedContinuation<Void, Never>] = []
        let field: PhoneSpokenField
        private(set) var hold: Int?
        init(_ field: PhoneSpokenField = .message) {
            self.field = field
            dictation.link = home
            // Four samples are a piece, and no stretch is a pause.
            dictation.cutter = { PhoneRecordingPieces(pauseFrom: 4, longest: 4) }
            dictation.again = { await withCheckedContinuation { self.resting.append($0) }; self.woken -= 1 }
            come()
            dictation.heard(PhoneDictationView(offered: true, modelReady: true))
        }
        /// The view that keeps the field comes, and leaves with the field's text kept.
        func come() {
            hold = dictation.opens(field, .init(read: { self.text }, write: { self.text = $0 }, send: { self.sent.append(self.text); self.text = "" }))
        }
        func leave() { if let hold { dictation.closes(field, hold) }; hold = nil }
        /// The dictation's own tasks have run until each waits for the test.
        func settle() async {
            for turn in 0..<10_000 {
                await Task.yield()
                let opening = dictation.listening != nil && sound.hear == nil
                if turn > 2, !opening, woken == 0, dictation.pieces.out == nil || !home.asked.isEmpty { return }
            }
            Issue.record("the dictation never came to rest")
        }
        func listen(caret: Int? = nil) async { dictation.start(field, caret: caret, audio: sound); await settle() }
        func speak(_ piece: Int, samples: Int = 4) { sound.hear?([Float](repeating: Float(piece + 1) / 16, count: samples)) }
        static func piece(_ pcm: Data) -> Int { Int((Double(pcm.withUnsafeBytes { $0.loadUnaligned(as: Int16.self) }) / 32768 * 16).rounded()) - 1 }
        func answer(_ with: PhoneDictationAnswer? = nil) async {
            guard !home.asked.isEmpty else { Issue.record("no piece waits for its words"); return }
            let one = home.asked.removeFirst()
            one.answer.resume(returning: with ?? .words("word\(Self.piece(one.pcm))"))
            await settle()
        }
        func lose() async { for one in home.asked { one.answer.resume(throwing: PhoneError.unavailable) }; home.asked = []; await settle() }
        func rest() async { let now = resting; resting = []; woken += now.count; for one in now { one.resume() }; await settle() }
        var rests: Int { resting.count }
        /// Every held request ends, or its task would outlive the test.
        func end() async { dictation.forget(field); home.takesSpeech = false; await lose(); await rest() }
    }

    enum Event: String { case speak, check, send, write, fail, drop, hang, back, rest, off, on, tryAgain, leave, come }
    struct Budget { var pieces = 3, drops = 1, hangs = 1, fails = 2, offs = 1, leaves = 1 }

    /// One order of events as it happens, on a phone of its own.
    @MainActor private final class Walk {
        let bench = Bench()
        private var left = Budget(), spoken = 0, pressed = false, refusedSincePress = false

        func step(_ event: Event) async {
            let dictation = bench.dictation, home = bench.home
            switch event {
            case .speak: bench.speak(spoken); spoken += 1
            case .check: dictation.finish()
            case .send: pressed = true; dictation.finish(sending: true)
            case .write: await bench.answer()
            case .fail: left.fails -= 1; await bench.answer(.failed(.failed))
            // The connection goes with the piece's answer; the computer may have written it all the same.
            case .drop: left.drops -= 1; home.takesSpeech = false; await bench.lose()
            case .hang: left.hangs -= 1; await bench.lose()
            case .back: home.takesSpeech = true; dictation.reached()
            case .rest: await bench.rest()
            case .off: left.offs -= 1; dictation.heard(PhoneDictationView(offered: false)); if !home.asked.isEmpty { await bench.answer(.failed(.off)) }
            case .on: dictation.heard(PhoneDictationView(offered: true, modelReady: true))
            case .tryAgain: dictation.tryAgain(bench.field)
            // A press of Send whose words had not all come goes with the view.
            case .leave: left.leaves -= 1; bench.leave(); if bench.sent.isEmpty { pressed = false }
            case .come: bench.come()
            }
            await bench.settle()
            if pressed, dictation.refusal(bench.field) != nil { refusedSincePress = true }
        }

        /// Checks the rule where the order stands, and says that state and what can happen there.
        func look(_ trace: [Event]) -> (state: String, can: [Event], done: Bool) {
            let dictation = bench.dictation, home = bench.home
            func after() -> Comment { Comment(rawValue: "after \(trace.map(\.rawValue).joined(separator: " "))") }
            let words = (bench.sent.joined() + bench.text).split(separator: " ").map(String.init)
            #expect(words == (0..<spoken).prefix(words.count).map { "word\($0)" }, after())
            let missing = spoken - words.count
            #expect(dictation.waits(bench.field) == (missing > 0 || dictation.listening != nil), after())
            // A send takes every spoken word, and a press that nothing refused goes once they are in.
            #expect(bench.sent.count <= 1 && (bench.sent.isEmpty || missing == 0), after())
            if pressed, missing == 0, !refusedSincePress { #expect(bench.sent.count == 1, after()) }

            let refused = dictation.refusal(bench.field) != nil
            var can: [Event] = []
            if !home.asked.isEmpty { can.append(.write) }
            if !home.takesSpeech { can.append(.back) }
            if bench.rests > 0 { can.append(.rest) }
            if !dictation.view.offered { can.append(.on) }
            if refused { can.append(.tryAgain) }
            if bench.hold == nil { can.append(.come) }
            #expect(missing == 0 || !can.isEmpty, "a piece nobody sends again \(after())")
            if dictation.listening != nil {
                if spoken < left.pieces { can.append(.speak) }
                can += [.check, .send]
            }
            if left.fails > 0, !home.asked.isEmpty { can.append(.fail) }
            if left.drops > 0, home.takesSpeech { can.append(.drop) }
            if left.hangs > 0, !home.asked.isEmpty { can.append(.hang) }
            if left.offs > 0, dictation.view.offered { can.append(.off) }
            if left.leaves > 0 { can.append(.leave) }
            let state = "\(left.pieces) \(left.drops) \(left.hangs) \(left.fails) \(left.offs) \(left.leaves) "
                + "\(bench.hold != nil) \(spoken) \(pressed) \(refusedSincePress) \(bench.text)|\(bench.sent.joined(separator: ","))|\(home.takesSpeech) \(bench.rests) "
                + "\(home.asked.map { "\(Bench.piece($0.pcm))" }.joined(separator: ",")) \(dictation.view.offered) \(dictation.listening != nil) \(dictation.sends != nil) "
                + dictation.pieces.kept.map { "\($0.number)\($0.refused?.rawValue ?? "")\($0.tried)" }.joined(separator: ",")
            return (state, can, missing == 0 && dictation.listening == nil)
        }
    }

    /// Every order of events up to the budget runs on the phone's real class; an order that reaches a state already tried
    /// goes no further. The microphone and the computer are models. A walk goes on from each new state with the first thing
    /// that can happen there and leaves the others to walks of their own: starting over for each order held the main
    /// thread long enough for other tests to run out of time.
    @Test func everyPieceGivesItsWordsOnceAndInOrderAndSendWaitsForThem() async {
        var seen: Set<String> = [], left: [[Event]] = [[]], at = 0, ends = 0
        while at < left.count {
            var trace = left[at]
            at += 1
            let walk = Walk()
            await walk.bench.listen()
            for event in trace { await walk.step(event) }
            while true {
                let (state, can, done) = walk.look(trace)
                guard seen.insert(state).inserted else { break }
                // Nothing is left to say or send, so no later event changes the words.
                if done { ends += 1; break }
                guard let next = can.first else { break }
                left += can.dropFirst().map { trace + [$0] }
                trace.append(next)
                await walk.step(next)
            }
            await walk.bench.end()
        }
        print("dictation orders: \(seen.count) states, \(ends) finished, \(left.count) walks")
        #expect(seen.count > 1000 && ends > 100)
    }

    @Test func wordsGoInAtTheCursorWithTheComputersSpacing() {
        for (text, caret, spoken, now, next) in [
            ("", 0, " Yes. ", "Yes. ", 5), ("Ship it.", 8, "Then rest", "Ship it. Then rest ", 19),
            ("Ship now", 4, "it", "Ship it now", 7), ("(", 1, "maybe", "(maybe ", 7), ("Ship, now", 4, "it", "Ship it, now", 7),
            ("Ship", 4, " ", "Ship", 4), ("👍🏽ok", 1, "a", "a 👍🏽ok", 2),
        ] {
            let put = PhoneSpokenWords.put(spoken, in: text, at: caret)
            #expect(put.text == now && put.caret == next, "\(text) + \(spoken)")
        }
        #expect(PhoneSpokenWords.moved(4, from: "Ship now", to: "Please Ship now") == 11)
        #expect(PhoneSpokenWords.moved(4, from: "Ship now", to: "Ship right now") == 4)
    }

    /// Words land where the cursor stood, each piece after the one before, while the person types elsewhere.
    @Test func laterPiecesFollowTheCursor() async {
        let bench = Bench()
        bench.text = "Ship on Friday"
        await bench.listen(caret: 4)
        bench.speak(0); await bench.settle(); await bench.answer()
        #expect(bench.text == "Ship word0 on Friday")
        bench.text = "Yes. " + bench.text
        bench.speak(1); await bench.settle(); await bench.answer()
        #expect(bench.text == "Yes. Ship word0 word1 on Friday")
        await bench.end()
    }

    @Test func everyEndingButTheCrossKeepsWhatWasHeard() async {
        let reply = PhoneSpokenField.reply(card: "a")
        for end in [{ (bench: Bench) in bench.dictation.shows(card: "b") }, { $0.sound.lost?() }, { $0.dictation.finish() },
                    { $0.dictation.heard(PhoneDictationView()) }] {
            let bench = Bench(reply)
            await bench.listen()
            bench.dictation.shows(card: "a")
            bench.speak(0, samples: 2)
            end(bench); await bench.settle()
            #expect(bench.dictation.listening == nil && bench.sound.stops == 1 && bench.dictation.waits(card: "a") && !bench.dictation.waits(card: "b"))
            bench.speak(1); await bench.settle(); await bench.answer()
            #expect(bench.text == "word0 " && bench.sent.isEmpty && !bench.dictation.waits(reply))
            await bench.end()
        }
        let bench = Bench()
        await bench.listen()
        bench.speak(0); await bench.settle(); await bench.answer()
        bench.speak(1, samples: 2)
        bench.dictation.cancel(); await bench.settle()
        #expect(bench.text == "word0 " && !bench.dictation.waits(.message) && bench.home.asked.isEmpty)
    }

    /// A card that left the screen takes its words in the draft the session keeps. The message box takes its own at its
    /// cursor once it is back, and those of a field that is gone after what it holds.
    @Test func wordsOutliveTheirFieldsView() async {
        for (field, kept) in [(PhoneSpokenField.reply(card: "a"), true), (.reply(card: "a"), false), (.message, false)] {
            let bench = Bench(field)
            var box = "Hello"
            if field != .message { _ = bench.dictation.opens(.message, .init(read: { box }, write: { box = $0 })) }
            if kept { bench.home.kept[field] = "Yes." }
            bench.text = "Ship on Friday"
            await bench.listen(caret: kept ? nil : 4)
            bench.speak(0); await bench.settle()
            bench.speak(1, samples: 2)
            bench.leave(); await bench.settle()
            #expect(bench.dictation.listening == nil && bench.dictation.adrift == (kept || field == .message ? [] : [field]))
            await bench.answer(); await bench.answer()
            #expect(bench.home.kept[field] == (kept ? "Yes. word0 word1 " : nil))
            #expect(box == (kept || field == .message ? "Hello" : "Hello\n\nword0 word1 ") && bench.text == "Ship on Friday")
            #expect(bench.dictation.waits(field) == (field == .message))
            bench.come()
            #expect(bench.text == (field == .message ? "Ship word0 word1 on Friday" : "Ship on Friday") && !bench.dictation.waits(field))
            await bench.end()
        }
    }

    /// Home, its message box alone or the panel goes out of sight: a field there ends and keeps its words, and others go on.
    @Test func aFieldOutOfSightStopsListening() async {
        for (field, home, box, panel) in [(PhoneSpokenField.reply(card: "a"), true, false, false), (.message, true, true, false),
                                          (.steer(task: "t"), false, false, true)] {
            for (hides, ends) in [(0, home), (1, box), (2, panel)] {
                let bench = Bench(field)
                await bench.listen()
                bench.speak(0, samples: 2)
                bench.dictation.hides(home: false, box: false, panel: false)
                #expect(bench.dictation.listening == field)
                bench.dictation.hides(home: hides == 0, box: hides == 1, panel: hides == 2); await bench.settle()
                #expect((bench.dictation.listening == nil) == ends && bench.dictation.pieces.waits(field) == ends, "\(field) \(hides)")
                await bench.end()
            }
        }
    }

    @Test func aMicrophoneThatStaysShutSaysWhyAndGivesItBack() async {
        for (allows, opens, notice) in [(false, true, PhoneDictation.Notice.microphoneOff), (true, false, .notOpened)] {
            let bench = Bench()
            bench.sound.allows = allows; bench.sound.opens = opens
            var owned: [Bool] = []
            bench.dictation.owns = { owned.append($0) }
            await bench.listen()
            #expect(bench.dictation.listening == nil && bench.dictation.notices == [.message: notice] && owned == [true, false])
            #expect(bench.home.starts == (allows ? 1 : 0))
        }
    }

    @Test func aPieceEndsAtAPauseFromTwentySecondsAndAtThirtyWithoutOne() {
        let speech = [Float](repeating: 0.25, count: 1600), pause = [Float](repeating: 0.002, count: 1600)
        func seconds(_ at: (Int) -> [Float]) -> (Double, PhoneRecordingPieces.Verdict) {
            var pieces = PhoneRecordingPieces()
            for tenth in 0..<400 { let verdict = pieces.hear(at(tenth)); if verdict != .listen { return (Double(tenth + 1) / 10, verdict) } }
            return (0, .listen)
        }
        #expect(seconds { _ in speech } == (30, .piece))
        // Breaths of 0.3 seconds at 15 and 22 seconds: only the second is far enough in.
        #expect(seconds { (150..<153).contains($0) || (220..<223).contains($0) ? pause : speech } == (22.2, .piece))
    }
}
