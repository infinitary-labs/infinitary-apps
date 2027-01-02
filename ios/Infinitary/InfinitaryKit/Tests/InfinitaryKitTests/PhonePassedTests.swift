import Foundation
import Testing
@testable import InfinitaryKit

/// `answers-between-parts`: the answer to a press goes ahead of a card list still on its way, which may take minutes on a
/// slow link. The rules, for a choice pressed on a card:
///
/// 1. Once the computer took it, the card stays away until every list its answer went ahead of has landed, however long
///    that takes: a list a newer one replaced, a drop, a replay and a reload included.
/// 2. Every press ends, and a card the computer's lists still hold then comes back.
///
/// Android's `PhonePassedTest` holds them on its whole session.
@MainActor @Suite struct PhonePassedTests {
    /// Bounded check, on the real ledger and what it reads of the pushes: every order of one press, one other card list, two
    /// 15-second waits and one drop, whose next connection replays or reads everything again.
    @Test(arguments: [true, false]) func aPressedCardStaysAwayUntilTheListsItsAnswerPassedHaveLanded(shows: Bool) {
        let found = PhonePassedOrders.everyOrder(shows: shows)
        #expect(found.broken == nil)
        #expect(found.ends == ["accepted, ahead", "accepted, in order", "lost, made", "lost, never made"])
    }

    /// The session's own part in it, over a stand-in computer and with the wait shortened: what it hears in the answer, in
    /// an emptied push, and in a list that lands.
    @Test func theSessionKeepsThePressedCardAwayWhileTheListIsOnItsWay() async throws {
        let computer = Computer()
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.acceptedWait = .milliseconds(50)
        session.start()
        defer { session.stop() }
        func wait(_ what: String, until ready: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !ready() {
                try #require(ContinuousClock.now < deadline, "\(what)")
                try await Task.sleep(for: .milliseconds(1))
            }
        }
        try await wait("The phone never read the cards") { session.readsCurrent && !session.cards.isEmpty }
        let card = try #require(session.cards.first)
        let rest = session.cards.dropFirst().map(\.value)
        // Three lists are on their way as the press is answered; the last is the one without the card.
        computer.after = 3
        let press = PhoneIntent.Kind.choose(card: card.id, lifecycle: card.lifecycleID, offer: card.offerID)
        _ = try await session.change(press, .act, [.string(card.id), .string("go")])
        func staysAway(_ what: String) async throws {
            try await Task.sleep(for: .milliseconds(300))
            #expect(!session.cards.contains { $0.id == card.id }, "\(what)")
        }
        try await staysAway("Six waits went by with every list on its way")
        computer.push(1, [card.value] + rest)
        try await staysAway("An older list landed")
        computer.replaced(2, by: 4); computer.replaced(3, by: 4)
        try await staysAway("The list it waits for was replaced by a later one")
        // This computer's lists go on holding the card, so once the last one lands the card comes back.
        computer.push(4, [card.value] + rest)
        try await wait("The press never ended") { session.cards.contains { $0.id == card.id } }
        #expect(session.changeNotice == nil)
    }

    /// A computer that answers a choice ahead of the pushes up to `after`; the sample home answers every read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        var after = 0
        init() { socket = home.connect() }

        func push(_ seq: Int, _ cards: [PhoneJSON]) {
            say(["t": "push", "seq": seq, "channel": "inf:cards", "payload": (try? PhoneJSON.array(cards).foundation) ?? NSNull()])
        }
        func replaced(_ seq: Int, by: Int) { say(["t": "push", "seq": seq, "channel": "inf:replaced", "payload": NSNull(), "by": by]) }
        private func say(_ frame: [String: Any], between: Bool = false) {
            let text = String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self)
            socket.deliver(between ? "\n" + text : text)
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["channel"] as? String == PhoneCardRequest.act.rawValue {
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": [String: Any](), "after": after], between: true)
            } else { try await socket.send(message) }
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }
}

/// The computer, the link and the phone's ledger. The link delivers in order; only the answer to the press passes. Where
/// `shows` is false, the computer's lists go on holding the card it took the press on. Android's twin drives its session.
struct PhonePassedOrders {
    enum Step { case list, press, take, replace, land, answer, wait, drop, replay, reload }
    /// A push, or the card list a reload or a lost answer has the phone read.
    private struct OnItsWay { let seq: Int?; let holds: Bool; var by: Int?; var replayed = false }

    let shows: Bool
    private var ledger = PhoneIntentLedger(), passed = PhonePassed()
    private var phone = [Self.card], welcome = 1
    private var seq = 0, link: [OnItsWay] = []
    private var listed = false, pressed: Int?, sent = false, taken = false, answer = false
    private var heard: String?, after = 0, waits = 0, linked = true, dropped = false
    /// Every list the answer went ahead of, or the one that carries what it did, has landed; what is read later is not one.
    private var arrived = false

    private static let card = try! PhoneCard(.object(["id": .string("c"), "title": .string("Chart"), "author": .string("firstmate"),
                                                      "body": .string("<p>Chart</p>"), "lifecycleId": .string("life"),
                                                      "offerId": .string("offer"), "actions": .array([])]))
    private init(shows: Bool) { self.shows = shows }

    private var gone: Bool { taken && shows }
    private var away: Bool { PhoneIntentFold.cards(phone, ledger.drawn).isEmpty }
    private var behind: Bool { heard == "accepted" && !arrived }
    private mutating func push() { seq += 1; link.append(OnItsWay(seq: seq, holds: !gone)) }

    private func steps() -> [Step] {
        guard linked else { return [.replay, .reload] }
        var steps: [Step] = []
        if !listed { steps.append(.list) }
        // The phone reaches the computer again once it has read the cards.
        if pressed == nil { steps.append(.press) }
        if sent, !taken { steps.append(.take) }
        if link.filter({ $0.seq != nil && $0.by == nil }).count > 1 { steps.append(.replace) }
        if !link.isEmpty { steps.append(.land) }
        if answer { steps.append(.answer) }
        if heard == "accepted", waits < 2 { steps.append(.wait) }
        if !dropped, pressed != nil, !link.isEmpty || heard == nil { steps.append(.drop) }
        return steps
    }

    /// As `ReadOnlySession.accept` does once its wait is over.
    private mutating func pass() { if let pressed, !passed.behind { _ = ledger.step(.waited(pressed)) } }

    private mutating func take(_ step: Step) -> String? {
        switch step {
        case .list: listed = true; push()
        case .press:
            pressed = ledger.add(.choose(card: "c", lifecycle: "life", offer: "offer")); sent = true
            if !away { return "The card did not leave at the tap" }
        case .take: taken = true; push(); answer = true
        case .replace:
            let last = link.last { $0.seq != nil }?.seq
            for at in link.indices where link[at].seq != nil && link[at].seq != last && link[at].by == nil { link[at].by = last }
        case .land:
            let next = link.removeFirst()
            if let seq = next.seq { passed.landed(seq, replacedBy: next.by) } else { passed.cardsRead() }
            if let by = next.by, let seq = next.seq, seq <= after { after = max(after, by) }
            if next.by == nil {
                phone = next.holds ? [Self.card] : []
                _ = ledger.step(.heard(.cards(phone), welcome: next.replayed ? .min : welcome))
            }
        case .answer:
            // Ahead of every push still on its way, the newest of which it names.
            after = link.compactMap(\.seq).max() ?? 0
            if after > 0 { passed.answered(after: after) }
            answer = false; heard = "accepted"
            _ = ledger.step(.accepted(pressed!, welcome: welcome))
        case .wait: waits += 1; pass()
        case .drop:
            dropped = true; linked = false; answer = false; sent = false
            if heard == nil { heard = "lost"; _ = ledger.step(.lost(pressed!, welcome: welcome)) }
        case .replay, .reload:
            linked = true; welcome += 1
            let lost = ledger.intents.contains { if case .unknown = $0.state { true } else { false } }
            if step == .reload { link = []; passed.reloaded(at: seq) } else { for at in link.indices { link[at].replayed = true } }
            if step == .reload || lost { link.append(OnItsWay(seq: nil, holds: !gone)) }
        }
        if heard == "accepted", !link.contains(where: { $0.seq.map { $0 <= after } ?? true }) { arrived = true }
        return broken()
    }

    private func broken() -> String? { taken && (shows || behind) && !away ? "The card came back" : nil }

    private mutating func atRest() -> String? {
        pass()
        if let broken = broken() { return broken }
        if !ledger.isEmpty { return "The press never ended" }
        return away == gone ? nil : "The card is \(away ? "away" : "up") at the end"
    }

    struct Found { var orders = 0; var ends: Set<String> = []; var broken: String? }

    static func everyOrder(shows: Bool) -> Found {
        var found = Found()
        func explore(_ world: PhonePassedOrders, _ path: [Step]) {
            let steps = world.steps()
            if steps.isEmpty {
                var rest = world
                found.orders += 1
                found.ends.insert(world.heard == "accepted" ? (world.after > 0 ? "accepted, ahead" : "accepted, in order")
                    : world.taken ? "lost, made" : "lost, never made")
                if let what = rest.atRest() { found.broken = "\(what)\n\(path)" }
            }
            for step in steps where found.broken == nil {
                var next = world
                if let what = next.take(step) { found.broken = "\(what)\n\(path + [step])" } else { explore(next, path + [step]) }
            }
        }
        explore(PhonePassedOrders(shows: shows), [])
        return found
    }
}
