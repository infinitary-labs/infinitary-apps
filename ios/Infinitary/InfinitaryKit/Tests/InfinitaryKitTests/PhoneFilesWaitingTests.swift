import Foundation
import Testing
@testable import InfinitaryKit

/// A photo that waits in a card's field is told to every other screen, and what waits on another screen shows here
/// (docs/card-authoring.md, "Files that wait elsewhere"), as Android's `PhoneFilesWaitingTest` checks.
@MainActor struct PhoneFilesWaitingTests {
    /// The first mate's computer as far as a phone's list goes: one connection at a time, and what its record holds of this
    /// phone. A card that ends or opens anew takes what waited for it out of the record before the phone hears of it.
    @MainActor final class Home {
        var reach = false
        /// What the record holds of this phone, by card; nil from a connection's start until its first list.
        var record: [String: Int]?
        /// Every list heard, as it came.
        var heard: [[PhoneJSON]] = []
        /// Whether a list left the phone and has not arrived.
        private var onItsWay = false
        private(set) var drafts: PhoneCardDrafts!

        init() {
            drafts = PhoneCardDrafts(
                // It keeps no words: each change is refused, so they stay on the phone alone.
                send: { _, _ in .object(["refused": .string("closed")]) },
                canSend: { [weak self] in self?.reach == true },
                sendWaiting: { [weak self] pages in
                    // The list takes a moment to arrive, as on a real connection.
                    self?.onItsWay = true
                    await Task.yield()
                    self?.onItsWay = false
                    guard let self, self.reach else { throw PhoneError.unavailable }
                    self.heard.append(pages)
                    self.record = Dictionary(uniqueKeysWithValues: pages.flatMap { $0["cards"].list }.compactMap { one in
                        one["card"].text.map { ($0, Int(one["pictures"].numeric ?? 0) + Int(one["files"].numeric ?? 0)) }
                    })
                },
                later: { _ in PhoneDraftTimer {} })
        }

        func welcome(knows: Bool) {
            record = nil
            reach = true
            drafts.saysWaiting(knows)
            drafts.reached()
        }
        /// Until every list on its way, and the one that waited behind it, was said.
        func settle() async { while drafts.photos.sending { await Task.yield() } }
        /// A list the phone has to say leaves, and has not arrived.
        func leave() async { while drafts.photos.sending && !onItsWay { await Task.yield() } }
    }

    private static func waiting(_ value: PhoneJSON, now: Date) -> PhoneWaitingElsewhere? {
        guard case .object(var fields) = value else { return nil }
        if let ago = value["minutesAgo"].numeric { fields["heardAt"] = .number(now.timeIntervalSince1970 * 1000 - ago * 60_000) }
        return PhoneWaitingElsewhere(.object(fields))
    }

    private static func elsewhere(_ page: String = "a", device: String? = "mac-2", pictures: Int = 1) -> PhoneJSON {
        .object(["page": .string(page), "device": device.map(PhoneJSON.string) ?? .null, "name": .string("MacBook Pro"),
                 "pictures": .number(Double(pictures)), "files": .number(0)])
    }

    private static func draft(_ card: String, waiting: [PhoneJSON]) throws -> PhoneCardDraft {
        let fields: [String: PhoneJSON] = ["cardId": .string(card), "lifecycle": .string("open-1"), "revision": .number(0), "answers": .array([]),
                                           "words": .string(""), "notes": .array([]), "waiting": .array(waiting)]
        return try #require(PhoneCardDraft(.object(fields)))
    }

    @Test func saysWhatWaitsInTheComputersWords() throws {
        let url = try #require(Bundle.module.url(forResource: "FilesWaiting", withExtension: "json", subdirectory: "Fixtures"))
        let readings = try JSONDecoder().decode(PhoneJSON.self, from: Data(contentsOf: url)).list
        #expect(!readings.isEmpty)
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 10, day: 14, hour: 15, minute: 30)))
        for reading in readings {
            let entries = reading["waiting"].list.compactMap { Self.waiting($0, now: now) }
            #expect(entries.count == reading["waiting"].list.count)
            let at = entries.compactMap(\.heardAt).first.map { Date(timeIntervalSince1970: $0 / 1000) } ?? now
            let when = now.timeIntervalSince(at) < 86_400 ? PhoneFormats.time(at) : PhoneFormats.monthDayTime(at)
            let lines = PhoneWaitingLine.lines(entries, own: "phone-1", now: now)
            #expect(lines.map(\.words) == reading["lines"].list.map { ($0["words"].text ?? "").replacingOccurrences(of: "{when}", with: when) },
                    "\(reading["name"].text ?? "")")
            #expect(lines.map(\.filesOnly) == reading["lines"].list.map { $0["filesOnly"].flag }, "\(reading["name"].text ?? "")")
        }
    }

    /// The phone's own photos are in the field already, and what its last run held went with that run.
    @Test func saysNothingOfWhatItsOwnDeviceHolds() throws {
        let own = try #require(PhoneWaitingElsewhere(Self.elsewhere(device: "phone-1")))
        #expect(PhoneWaitingLine.lines([own], own: "phone-1").isEmpty)
    }

    @Test func showsWhatWaitsForTheCardsPresentOpeningAndTakesItBack() throws {
        let home = Home(), card = PhoneCardDraftsTests.card("a")
        home.drafts.cards([card])
        home.welcome(knows: true)
        home.drafts.welcome([try Self.draft("a", waiting: [Self.elsewhere()])], asked: home.drafts.reading())
        #expect(home.drafts.waiting(card).map(\.pictures) == [1])
        #expect(home.drafts.waiting(PhoneCardDraftsTests.card("a", opening: "open-2")).isEmpty)
        // A live draft heard while a read was out is newer than what the read answers.
        let asked = home.drafts.reading()
        home.drafts.heard(try Self.draft("a", waiting: [Self.elsewhere(pictures: 2)]))
        home.drafts.welcome([try Self.draft("a", waiting: [Self.elsewhere()])], asked: asked)
        #expect(home.drafts.waiting(card).map(\.pictures) == [2])
        home.drafts.heard(try Self.draft("a", waiting: []))
        #expect(home.drafts.waiting(card).isEmpty)
        // A read that no longer names the card takes its line, and so does a computer that does not know the change.
        home.drafts.heard(try Self.draft("a", waiting: [Self.elsewhere()]))
        home.drafts.welcome([], asked: home.drafts.reading())
        #expect(home.drafts.waiting(card).isEmpty)
        home.drafts.heard(try Self.draft("a", waiting: [Self.elsewhere()]))
        home.welcome(knows: false)
        #expect(home.drafts.waiting(card).isEmpty)
    }

    /// Words the computer refused stay on the phone alone, and a draft that only says what waits elsewhere holds none, so it
    /// takes none of them away: neither live nor, once the card ended, as the next welcome reads it.
    @Test func aDraftThatOnlySaysWhatWaitsLeavesTheWordsOnlyThePhoneHolds() async throws {
        let home = Home()
        home.drafts.cards([PhoneCardDraftsTests.card("a")])
        home.welcome(knows: true)
        home.drafts.type("a", words: "After the tide")
        home.drafts.welcome([])
        // Waits for the computer's answer.
        _ = await home.drafts.minusPutsAside("a")
        home.drafts.heard(try Self.draft("a", waiting: [Self.elsewhere()]))
        #expect(home.drafts.words["a"] == "After the tide")
        home.drafts.cards([PhoneCardDraftsTests.card("a", ended: true)])
        home.drafts.welcome([try Self.draft("a", waiting: [Self.elsewhere()])])
        #expect(home.drafts.words["a"] == "After the tide")
    }

    /// A computer taken off the phone ends its drafts while a list is on its way: the list ends with them, and nothing reads
    /// them again.
    @Test func aListOnItsWayEndsWithItsDrafts() async throws {
        var sent = 0
        var drafts: PhoneCardDrafts? = PhoneCardDrafts(send: { _, _ in .null }, canSend: { true }, sendWaiting: { _ in sent += 1; await Task.yield() },
                                                       later: { _ in PhoneDraftTimer {} })
        drafts?.saysWaiting(true)
        drafts?.cards([PhoneCardDraftsTests.card("a")])
        drafts?.reached()
        try await wait("The welcome was told no list") { sent > 0 }
        drafts?.photosWait(["a": 1])
        drafts = nil
        for _ in 0..<12 { await Task.yield() }
        #expect(sent == 1)
    }

    // MARK: The connection

    /// A first mate's computer whose welcome names `changes`, and which keeps the phone's hello and every list it is sent;
    /// the sample home answers every read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, changes: [String], lock = NSLock()
        private var hello: PhoneJSON = .null, lists: [[PhoneJSON]] = []
        init(changes: [String]) { self.changes = changes; socket = home.connect() }

        var named: [String] { lock.withLock { hello["changes"].list.compactMap(\.text) } }
        var heard: [[PhoneJSON]] { lock.withLock { lists } }
        func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message else { return }
            let frame = try JSONDecoder().decode(PhoneJSON.self, from: Data(text.utf8))
            if frame["t"].text == "hello" {
                lock.withLock { hello = frame }
                say(["t": "welcome", "epoch": "sample", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "name": "Studio", "changes": changes])
            } else if frame["channel"].text == PhoneCardRequest.waiting.rawValue {
                lock.withLock { lists.append(frame["args"].list.first?.list ?? []) }
                say(["t": "result", "id": Int(frame["id"].numeric ?? 0), "ok": true, "value": NSNull()])
            } else { try await socket.send(message) }
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    private func joined(_ computer: Computer) async throws -> ReadOnlySession {
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        try await wait("The phone never read the cards") { session.readsCurrent && !session.cards.isEmpty }
        return session
    }

    private func wait(_ why: Comment, until met: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !met() {
            try #require(ContinuousClock.now < deadline, why)
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    @Test func aWelcomeIsToldTheWholeListAndTheComputersLineShows() async throws {
        let computer = Computer(changes: [PhoneContract.cardDrafts, PhoneContract.filesWaiting])
        let session = try await joined(computer)
        defer { session.stop() }
        #expect(computer.named.contains(PhoneContract.filesWaiting))
        try await wait("The welcome was told no list") { !computer.heard.isEmpty }
        #expect(computer.heard.allSatisfy { $0.isEmpty })
        let card = try #require(session.cards.first)
        session.cardDrafts.photosWait([card.id: 2])
        try await wait("A count that changed was not told") { computer.heard.last?.isEmpty == false }
        // The page's own id, each card's id and how many wait: nothing else leaves the phone.
        let page = try #require(computer.heard.last?.first)
        #expect(page["page"].text?.isEmpty == false)
        #expect(page == .object(["page": page["page"], "cards": .array([.object(["card": .string(card.id), "pictures": .number(2), "files": .number(0)])])]))

        var draft: [String: Any] = ["cardId": card.id, "revision": 0, "answers": [Any](), "words": "", "notes": [Any](),
                                    "waiting": [["page": "a", "device": "mac-2", "name": "MacBook Pro", "pictures": 1, "files": 0]]]
        draft["lifecycle"] = card.lifecycleID
        computer.say(["t": "live", "channel": PhoneCardRequest.draft.rawValue, "payload": draft])
        try await wait("What waits elsewhere never showed") { session.cardDrafts.waiting(card).map(\.name) == ["MacBook Pro"] }
    }

    @Test func aComputerFromBeforeTheChangeIsSentNoList() async throws {
        let computer = Computer(changes: [PhoneContract.cardDrafts])
        let session = try await joined(computer)
        defer { session.stop() }
        session.cardDrafts.photosWait([try #require(session.cards.first).id: 2])
        for _ in 0..<50 { await Task.yield() }
        #expect(computer.heard.isEmpty)
    }

    // MARK: Every order

    /// What happens between two events: every list arrives, one leaves and is still on its way, or nothing.
    private enum Pace: CaseIterable { case settled, onItsWay, atOnce }

    private enum Event: CaseIterable {
        case addA, removeA, addB, removeB, endA, openAAnew, leaveA, drop, welcome, welcomeOlder, type
    }

    /// Two rules, tried on the real drafts in every order of four events from a joined phone with two cards, each order at
    /// every `Pace`:
    ///
    /// 1. While a computer that knows the change is in reach, its record of this phone is what this phone's fields hold for the
    ///    cards it shows, from the welcome on, an empty list included.
    /// 2. Typing says no list, and a computer that does not know the change is never sent one.
    @Test func theComputerHoldsWhatTheFieldsHoldInEveryOrderOfFourEvents() async {
        var orders: [[Event]] = [[]]
        for _ in 0..<4 { orders = orders.flatMap { before in Event.allCases.map { before + [$0] } } }
        #expect(orders.count == 14_641)
        for order in orders { for pace in Pace.allCases {
            if let broken = await Self.play(order, pace: pace) {
                Issue.record("\(broken) in \(order), \(pace)")
                return
            }
        } }
    }

    private static func play(_ order: [Event], pace: Pace) async -> String? {
        let home = Home()
        var photos = ["a": 0, "b": 0]
        var opening = 1, ended = false, shown = true, knows = true, olderHeard = 0
        func cards() {
            home.record?["a"] = nil
            home.drafts.cards((shown ? [PhoneCardDraftsTests.card("a", opening: "open-\(opening)", ended: ended)] : []) + [PhoneCardDraftsTests.card("b")])
        }
        func broken(_ at: Int) -> String? {
            if !knows, home.heard.count != olderHeard { return "event \(at): an older computer was sent a list" }
            guard home.reach, knows else { return nil }
            let held = photos.filter { $0.value > 0 && ($0.key == "b" || shown) }
            return home.record == held ? nil : "event \(at): the computer holds \(String(describing: home.record)), the fields \(held)"
        }
        cards()
        home.welcome(knows: true)
        await home.settle()
        if let broken = broken(-1) { return broken }
        for (at, event) in order.enumerated() {
            let lists = home.heard.count
            switch event {
            case .addA: photos["a", default: 0] += 1; home.drafts.photosWait(photos)
            case .removeA: photos["a"] = 0; home.drafts.photosWait(photos)
            case .addB: photos["b", default: 0] += 1; home.drafts.photosWait(photos)
            case .removeB: photos["b"] = 0; home.drafts.photosWait(photos)
            case .endA: if shown && !ended { ended = true; cards() }
            case .openAAnew: opening += 1; ended = false; shown = true; cards()
            case .leaveA: shown = false; cards()
            case .drop: home.reach = false
            // A connection ends before the next one is welcomed, and what was on its way ends with it.
            case .welcome, .welcomeOlder:
                home.reach = false
                await home.settle()
                knows = event == .welcome
                olderHeard = home.heard.count
                home.welcome(knows: knows)
            case .type:
                home.drafts.type("a", words: "word \(at)")
                home.drafts.photosWait(photos)
                if pace == .settled { await home.settle(); if home.heard.count != lists { return "event \(at): typing said a list" } }
            }
            switch pace {
            case .settled: await home.settle(); if let broken = broken(at) { return broken }
            case .onItsWay: await home.leave()
            case .atOnce: break
            }
        }
        await home.settle()
        return broken(order.count)
    }
}
