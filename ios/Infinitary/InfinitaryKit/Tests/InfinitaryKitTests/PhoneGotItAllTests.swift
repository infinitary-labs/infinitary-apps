import Foundation
import Testing
@testable import InfinitaryKit

/// Issue #3258, "Clear many waiting note cards at once": its maintainers welcome one press that "takes only notes
/// about work that already merged" and "leaves out threads, unsent words and anything that still needs a press".
///
/// The rule: Got it on every merge note presses a card if and only if it is a live note the computer marked for it, with no
/// choices, its author owes no answer, it is within the project focus, shown or put aside, and nothing on this phone waits unsent or on its
/// way for it. Checked on every combination of the values below, through the session's own press, as the Mac's
/// `gotItAll.test.ts` and Android's `PhoneGotItAllTest` check it.
@MainActor @Suite struct PhoneGotItAllTests {
    /// A first mate's computer holding `cards` on the project filter's board, which keeps each Got it that reaches it
    /// and refuses the ones named in `refuses`; the sample home answers every other read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let cards: [[String: Any]], board: Any, refuses: [String: String]
        private let lock = NSLock()
        private var heard: [[Any]] = []
        /// The arguments of each Got it, in the order they came.
        var presses: [[Any]] { lock.withLock { heard } }

        init(cards: [[String: Any]], board: Any, refuses: [String: String] = [:]) {
            self.cards = cards; self.board = board; self.refuses = refuses
            socket = home.connect()
        }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            switch frame["channel"] as? String {
            case PhoneContract.cards: answer(frame, cards)
            case PhoneRequest.board.rawValue: answer(frame, board)
            case PhoneCardRequest.reply.rawValue: break // On its way for as long as the test runs.
            case PhoneCardRequest.noteDone.rawValue:
                let args = frame["args"] as? [Any] ?? []
                lock.withLock { heard.append(args) }
                answer(frame, refuses[args.first as? String ?? ""].map { ["refusal": $0] } ?? [String: Any]())
            default: try await socket.send(message)
            }
        }
        private func answer(_ frame: [String: Any], _ value: Any) {
            let result: [String: Any] = ["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": value]
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: result)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    private struct Case { let name: String, presses: Bool, fields: [String: Any] }
    private struct Held { let name: String, presses: Bool, hold: @MainActor (ReadOnlySession, String) -> Void }

    /// A note's button as the computer sends it (`NoteDone`, src/shared/cardLeave.ts).
    private static func button(_ label: String, _ word: String, closes: Bool, together: Bool = false) -> [String: Any] {
        var done: [String: Any] = ["label": label, "restWords": "", "closesTask": closes,
                                   "said": ["label": ["m": word], "restWords": ["m": "\(word)Rest"]]]
        if together { done["together"] = true }
        return ["noteDone": done]
    }
    private static let gotIt = button("Got it", "cardGotIt", closes: false, together: true)

    private static let buttons = [
        Case(name: "Got it on a merge note", presses: true, fields: gotIt),
        Case(name: "Got it on any other note", presses: false, fields: button("Got it", "cardGotIt", closes: false)),
        Case(name: "Done, closing its task", presses: false, fields: button("Done", "cardAnswerDone", closes: true)),
        Case(name: "Done, its task held open", presses: false, fields: button("Done", "cardAnswerDone", closes: false)),
        Case(name: "no button", presses: false, fields: [:]),
    ]
    private static let choices = [
        Case(name: "no choices", presses: true, fields: ["actions": [Any]()]),
        Case(name: "choices", presses: false, fields: ["actions": [["id": "yes", "label": "Yes", "default": true] as [String: Any]]]),
    ]
    private static let endings = [
        Case(name: "live", presses: true, fields: [:]),
        Case(name: "ended", presses: false, fields: ["ended": ["by": "crewmate", "at": 1, "line": "Its author closed it"] as [String: Any]]),
    ]
    private static let answers = [
        Case(name: "no answer owed", presses: true, fields: [:]),
        Case(name: "an answer owed", presses: false, fields: ["awaiting": "answer"]),
        Case(name: "replied to and still shown", presses: false, fields: ["awaiting": "answer", "sentBackAt": 1]),
        Case(name: "closing out", presses: false, fields: ["awaiting": "close-out", "sentBackAt": 1]),
    ]
    /// The board's `t-1` is in the focused project and its `t-5` in another.
    private static let places = [
        Case(name: "shown", presses: true, fields: ["taskId": "t-1"]),
        Case(name: "put aside", presses: true, fields: ["taskId": "t-1", "minimized": true]),
        Case(name: "about no task", presses: true, fields: [:]),
        Case(name: "in another project", presses: false, fields: ["taskId": "t-5"]),
        Case(name: "put aside in another project", presses: false, fields: ["taskId": "t-5", "minimized": true]),
    ]
    private static func reading(changed: Bool, skipped: Bool = false) -> PhoneJSON {
        .array([.object(["name": .string("when"), "question": .string("When"), "values": .array([.string("today")]),
                         "changed": .bool(changed), "skipped": .bool(skipped)])])
    }
    private static let held = [
        Held(name: "nothing", presses: true) { _, _ in },
        Held(name: "only spaces", presses: true) { $0.cardDrafts.type($1, words: "  \n") },
        Held(name: "a prefilled answer left as written", presses: true) { $0.cardDrafts.read($1, answers: reading(changed: false)) },
        Held(name: "a skipped question", presses: true) { $0.cardDrafts.read($1, answers: reading(changed: true, skipped: true)) },
        Held(name: "photos sent since", presses: true) { $0.cardDrafts.keep($1, .photos, true); $0.cardDrafts.keep($1, .photos, false) },
        Held(name: "words", presses: false) { $0.cardDrafts.type($1, words: "Which one?") },
        Held(name: "another screen's words, waiting on this field", presses: false) {
            $0.cardDrafts.typing($1, true)
            $0.cardDrafts.heard(PhoneCardDraft(cardID: $1, revision: 1, words: "From the Mac"))
        },
        Held(name: "a queued note", presses: false) { $0.cardDrafts.note($1, notes: [.object(["id": .string("n")])]) },
        Held(name: "a pick", presses: false) { $0.cardDrafts.read($1, answers: reading(changed: true)) },
        Held(name: "photos", presses: false) { $0.cardDrafts.keep($1, .photos, true) },
        Held(name: "a comment being written", presses: false) { $0.cardDrafts.keep($1, .comment, true) },
        Held(name: "a thrown choice waiting out its Undo", presses: false) { $0.cardDrafts.keep($1, .choice, true) },
        Held(name: "a reply on its way", presses: false) { session, id in
            Task { try? await session.change(.reply(card: id, text: "Which one?", before: 0), .reply, [.string(id), .string("Which one?")]) }
        },
    ]

    private static func card(_ id: String, _ parts: [String: Any]...) -> [String: Any] {
        parts.reduce(["id": id, "title": id, "author": "crewmate", "body": "<p>Read it.</p>", "actions": [Any]()]) {
            $0.merging($1) { _, new in new }
        }
    }

    private func board() throws -> Any {
        let url = try #require(Bundle.module.url(forResource: "PhoneProjectFocus.generated", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try #require(fixture["board"])
    }

    /// A phone in reach of `computer`, under a pin of its own, since the focus is kept by it.
    private func joined(_ computer: Computer, focus: String? = nil, pin: Character) async throws -> ReadOnlySession {
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: pin, count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.savedProjectFocus = focus
        session.start()
        try await wait("The phone never read the cards") { session.canChange && session.readsCurrent && session.board != nil && !session.cards.isEmpty }
        return session
    }

    private func wait(_ why: Comment, until met: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(60)
        while !met() {
            try #require(ContinuousClock.now < deadline, why)
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    @Test func thePressTakesExactlyTheMarkedNotesThatNeedNothingButAGotItInEveryCombination() async throws {
        var cards: [[String: Any]] = [], takes: [String: Bool] = [:]
        for button in Self.buttons { for choice in Self.choices { for ending in Self.endings { for answer in Self.answers { for place in Self.places {
            let parts = [button, choice, ending, answer, place]
            let id = parts.map(\.name).joined(separator: ", ")
            cards.append(Self.card(id, button.fields, choice.fields, ending.fields, answer.fields, place.fields))
            takes[id] = parts.allSatisfy(\.presses)
        } } } } }
        // 5 buttons, 2 choices, 2 endings, 4 answers and 5 places.
        let takeable = takes.values.filter { $0 }.count
        #expect(takes.count == 400)
        #expect(takeable == 3)

        let board = try board()
        for held in Self.held {
            let computer = Computer(cards: cards, board: board)
            let session = try await joined(computer, focus: "p-inf", pin: "g")
            defer { session.savedProjectFocus = nil; session.stop() }
            #expect(session.projectFocus == "p-inf")
            session.cardDrafts.welcome([])
            for id in takes.keys { held.hold(session, id) }
            if held.name == "a reply on its way" {
                try await wait("The replies never left") { session.ledger.intents.count == takes.count }
            }
            let expected = Set(takes.filter { $0.value && held.presses }.keys)
            #expect(Set(session.notesToGotIt.map(\.id)) == expected, "\(held.name)")
            await session.pressEveryGotIt()
            #expect(Set(computer.presses.compactMap { $0.first as? String }) == expected, "\(held.name)")
            #expect(computer.presses.count == expected.count, "\(held.name)")
        }
    }

    @Test func eachNoteLeavesAtTheTapWithItsOwnVersionAndARefusedOneComesBackSayingWhy() async throws {
        let changed = "This card changed. Look at it again."
        let computer = Computer(cards: [
            Self.card("read", Self.gotIt, ["lifecycleId": "life-1", "offerId": "offer-1"]),
            Self.card("changed", Self.gotIt, ["lifecycleId": "life-2", "offerId": "offer-2"]),
        ], board: try board(), refuses: ["changed": changed])
        let session = try await joined(computer, pin: "h")
        defer { session.stop() }

        await session.pressEveryGotIt()
        #expect(session.cards.map(\.id) == ["changed"])
        #expect(session.changeNotice?.words == changed)
        let versions: [String] = computer.presses.map { press in
            let sent = press.last as? [String: String] ?? [:]
            return "\(press[0]) \(sent["lifecycleId"] ?? "none") \(sent["offerId"] ?? "none")"
        }
        #expect(versions.sorted() == ["changed life-2 offer-2", "read life-1 offer-1"])
    }

    /// The Mac's window takes no change either while its first mate cannot make one.
    @Test func aPhoneOutOfReachOffersNothing() async throws {
        let session = try await joined(Computer(cards: [Self.card("read", Self.gotIt)], board: try board()), pin: "i")
        #expect(session.notesToGotIt.map(\.id) == ["read"])
        session.stop()
        #expect(session.notesToGotIt.isEmpty)
    }
}
