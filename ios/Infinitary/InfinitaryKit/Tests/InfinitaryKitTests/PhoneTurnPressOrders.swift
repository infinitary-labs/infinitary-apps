@testable import InfinitaryKit
import Foundation

/// The first mate's side of the computer and the connection to it, as the bounded check of Try again and the interrupt
/// drives the real ledger. Three messages are set aside: the last turn holds the two newest, and only a page of the
/// conversation the oldest. No push tells of a Try again, so the phone reads after each answer and once by itself; what a
/// reading says is what the computer held as it served it, and readings land in the order asked. An interrupt's turn is
/// pushed as stopping, then as gone, and only then answered; it may also end by itself. A drop loses the answers and
/// readings under way and the presses not taken. The welcome after it replays the pushes that waited, and the phone then
/// reads again. Android's `PhoneTurnPressOrders.kt` is the same.
struct PhoneTurnPressOrders {
    enum Move: String, Sendable {
        case newest, older, past, interrupt
        var ask: String { "ask-\(rawValue)" }
    }
    enum Step: Equatable { case press, take, refuse, over, finish, ask, serve, land, answer(Int), drop, back }
    enum Heard { case accepted, refused, lost }
    struct Pressed { let id: Int; let move: Move; var made = false; var heard: Heard?; var end: PhoneIntentEnd? }
    private enum Turn { case running, stopping, none }
    private struct Holding { var aside: Set<Move> = [.newest, .older, .past]; var turn = Turn.running }
    private struct Reading { var holds: Holding?; var replayed = false }

    private let script: [Move]
    private var ledger = PhoneIntentLedger()
    private(set) var pressed: [Pressed] = []
    private var home = Holding(), seen = Holding()
    private var readings: [Reading] = []
    private var going: [Int] = [], answers: [(id: Int, yes: Bool)] = []
    private var linked = true, dropped = false, read = false, welcome = 1

    init(_ script: [Move]) { self.script = script }
    private var interrupts: Bool { script[0] == .interrupt }

    // MARK: - What the computer writes

    private static func round(_ move: Move, _ held: Holding) -> [String: Any] {
        ["you": "Count the buoys", "askId": move.ask, "reply": held.aside.contains(move) ? ["text": "Interrupted", "interrupted": true] : NSNull()]
    }
    private static func read<T: Decodable>(_ json: Any) -> T {
        try! JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: json))
    }
    private static func turn(_ held: Holding) -> PhoneLastTurn { read(round(.newest, held).merging(["previous": round(.older, held)]) { $1 }) }
    private static func page(_ held: Holding) -> [PhoneConversationRound] {
        read([round(.past, held).merging(["kind": "message", "id": "a:1", "at": 1]) { $1 }])
    }
    private static func running(_ held: Holding) -> PhoneFirstmateTurn? {
        held.turn == .none ? nil : read(["id": "turn-1", "offered": true, "stopping": held.turn == .stopping])
    }

    // MARK: - The phone

    /// Whether the screen shows the message or the turn as if it had not been pressed.
    private func unpressed(_ move: Move) -> Bool {
        let turn = PhoneIntentFold.lastTurn(Self.turn(seen), ledger.drawn)
        return switch move {
        case .newest: turn?.reply?.interrupted == true
        case .older: turn?.previous?.reply?.interrupted == true
        case .past: PhoneIntentFold.rounds(Self.page(seen), ledger.drawn)[0].reply?.interrupted == true
        case .interrupt: PhoneIntentFold.running(Self.running(seen), ledger.drawn).map { !$0.isStopping } ?? false
        }
    }

    private mutating func step(_ event: PhoneIntentLedger.Event) {
        for ended in ledger.step(event) {
            if let at = pressed.firstIndex(where: { $0.id == ended.intent.id }) { pressed[at].end = ended.end }
        }
    }

    private mutating func land(_ reading: Reading) {
        seen = reading.holds!
        let from = reading.replayed ? Int.min : welcome
        if interrupts { return step(.heard(.running(Self.running(seen)), welcome: from)) }
        step(.heard(.turn(Self.turn(seen)), welcome: from))
        if script.contains(.past) { step(.heard(.page(Self.page(seen)), welcome: from)) }
    }

    // MARK: - Steps

    func steps() -> [Step] {
        guard linked else { return [.back] }
        var steps: [Step] = []
        if pressed.count < script.count, unpressed(script[pressed.count]) { steps.append(.press) }
        if !going.isEmpty { steps += [.take, .refuse] }
        if interrupts, home.turn == .running { steps.append(.over) }
        if home.turn == .stopping { steps.append(.finish) }
        if !interrupts, !read { steps.append(.ask) }
        if readings.contains(where: { $0.holds == nil }) { steps.append(.serve) }
        if readings.first?.holds != nil { steps.append(.land) }
        steps += answers.map { .answer($0.id) }
        if !dropped, !going.isEmpty || !answers.isEmpty || home.turn == .stopping { steps.append(.drop) }
        return steps
    }

    private func at(_ id: Int) -> Int { pressed.firstIndex { $0.id == id }! }

    /// Takes one step, and answers what broke a rule on the way.
    mutating func take(_ next: Step) -> String? {
        switch next {
        case .press:
            let move = script[pressed.count]
            let id = ledger.add(move == .interrupt ? .interruptTurn(turn: "turn-1") : .tryAgain(ask: move.ask))
            pressed.append(Pressed(id: id, move: move)); going.append(id)
            if unpressed(move) { return "\(move) was not drawn at the tap" }
        case .take:
            let id = going.removeFirst(), move = pressed[at(id)].move
            pressed[at(id)].made = true
            if move == .interrupt, home.turn == .running {
                home.turn = .stopping
                readings.append(Reading(holds: home))
            } else { home.aside.remove(move); answers.append((id, true)) }
        case .refuse: answers.append((going.removeFirst(), false))
        case .over, .finish:
            home.turn = .none
            readings.append(Reading(holds: home))
            if next == .finish, let one = pressed.first, one.heard == nil { answers.append((one.id, true)) }
        case .ask: read = true; readings.append(Reading())
        case .serve: readings[readings.firstIndex { $0.holds == nil }!].holds = home
        case .land: land(readings.removeFirst())
        case .answer(let id):
            let answer = answers.remove(at: answers.firstIndex { $0.id == id }!)
            pressed[at(id)].heard = answer.yes ? .accepted : .refused
            step(answer.yes ? .accepted(id, welcome: welcome) : .refused(id))
            if answer.yes, !interrupts { readings.append(Reading()) }
        case .drop:
            linked = false; dropped = true
            if !interrupts { readings = [] }
            answers = []; going = []
            for one in pressed where one.heard == nil { pressed[at(one.id)].heard = .lost; step(.lost(one.id, welcome: welcome)) }
        case .back:
            linked = true; welcome += 1
            for at in readings.indices { readings[at].replayed = true }
            readings.append(Reading(holds: interrupts ? home : nil))
        }
        return broken()
    }

    /// The rules that hold after every step.
    private func broken() -> String? {
        for press in pressed {
            let unmade = press.end == .refused || press.end == .unconfirmed
            if press.made, unmade { return "\(press.move) was made, and ended \(press.end!)" }
            // A turn that ended by itself leaves nothing to take back.
            if press.heard == .refused, press.end != .refused, !(press.end == .void && home.turn == .none) { return "\(press.move) was refused, and ended \(press.end.map(\.rawValue) ?? "never")" }
            if !unmade, unpressed(press.move) { return "\(press.move) was taken back early" }
        }
        return nil
    }

    /// The rules once everything has landed.
    private func brokenAtRest() -> String? {
        if !ledger.isEmpty { return "never ended: \(ledger.intents.map(\.kind))" }
        for press in pressed where press.heard == .lost && !press.made && press.end != .unconfirmed && home.turn != .none {
            return "\(press.move) was never made, and ended \(press.end.map(\.rawValue) ?? "never")"
        }
        return nil
    }

    static func everyOrder(_ script: [Move]) -> PhonePressOrders.Found {
        var found = PhonePressOrders.Found()
        func explore(_ world: PhoneTurnPressOrders, _ path: [Step]) {
            guard found.broken == nil else { return }
            let steps = world.steps()
            if steps.isEmpty {
                found.orders += 1
                for press in world.pressed { found.ends.insert("\(press.heard!) \(press.end?.rawValue ?? "never")") }
                if let what = world.brokenAtRest() { found.broken = "\(what)\n\(path)" }
            }
            for step in steps {
                var next = world
                if let what = next.take(step) { found.broken = "\(what)\n\(path + [step])"; return }
                explore(next, path + [step])
            }
        }
        explore(PhoneTurnPressOrders(script), [])
        return found
    }
}
