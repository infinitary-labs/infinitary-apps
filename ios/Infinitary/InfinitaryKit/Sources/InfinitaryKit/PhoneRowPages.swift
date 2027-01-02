import Foundation
import Observation

/// One row of a Settings page as the computer's script answers it, from its closed list of kinds
/// (src/renderer/src/settings/phoneSettingsPage.ts, `PhoneRow`).
public struct PhoneSettingRow: Decodable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Decodable, Sendable, CaseIterable {
        case line, note, group, `switch`, pick, text, longText = "long-text", sealed, amount, hours, action, question, copy, link, progress
    }
    public enum Tone: String, Decodable, Sendable { case plain, primary, danger, warn }
    public struct Option: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let label: String
        public let note: String?
        public let off: Bool?
    }
    public let id: String
    public let kind: Kind
    public let label: String?
    public let note: String?
    public let value: String?
    public let text: String?
    public let tone: Tone?
    public let on: Bool?
    public let options: [Option]?
    /// What a sealed field says is kept now, never any of it.
    public let standing: String?
    public let placeholder: String?
    /// The button that saves a field; absent, the page follows every keystroke.
    public let send: String?
    public let before: String?
    public let after: String?
    /// Times of day as `HH:MM`.
    public let from: String?
    public let to: String?
    public let yes: String?
    public let no: String?
    public let url: String?
    public let share: Double?
    public let opens: Bool?
    public let off: Bool?
    public let busy: Bool?

    public var live: Bool { off != true && busy != true }
}

/// A Settings page as the script answers it (`PhonePageView`).
public struct PhoneRowPage: Decodable, Sendable, Equatable {
    public struct Problem: Decodable, Sendable, Equatable {
        public let row: String?
        public let text: String
    }
    /// Stable while it is the same page, so a draft dies with it.
    public let id: String
    public let title: String
    /// Under another page: the way back shows.
    public let under: Bool
    public let rows: [PhoneSettingRow]
    public let problem: Problem?
}

/// The computer's Settings pages that change things from the phone (docs/ios.md, "Settings pages that change"). The
/// computer's script holds every rule and sentence; this asks the owner's yes, carries requests and keeps what the
/// computer answered. What is typed into a sealed field stays here until its one request, never in the script.
/// Everything here is in memory alone.
@MainActor @Observable public final class PhoneRowPages {
    public private(set) var page: PhoneRowPage?

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let words: PhoneSettingsWords?
    @ObservationIgnored private let gate: PhoneSubscriptions.Gate
    @ObservationIgnored private var state: PhoneJSON = .null
    @ObservationIgnored private var answers: [String: PhoneJSON] = [:]
    @ObservationIgnored private var refused: [String: PhoneJSON] = [:]
    /// The newest read of each name; an older one that answers later is dropped.
    @ObservationIgnored private var asked: [String: Int] = [:]
    /// A sealed field's words, held only while the script waits on that row's yes.
    @ObservationIgnored private var held: (row: String, text: String)?

    private struct Reading: Decodable { let `as`: String; let channel: String; let args: [PhoneJSON]? }
    private struct Output: Decodable {
        struct Effect: Decodable {
            let `do`: String
            let id: String?
            let reason: String?
            let channel: String?
            let args: [PhoneJSON]?
            let takes: String?
            let sealed: String?
            let long: Bool?
            let reads: [Reading]?
        }
        let state: PhoneJSON
        let view: PhoneRowPage?
        let effects: [Effect]
    }

    public init(session: ReadOnlySession, script: String?, gate: @escaping PhoneSubscriptions.Gate) {
        self.session = session
        words = script.flatMap { PhoneSettingsWords(script: $0) }
        self.gate = gate
    }

    // MARK: What the person does

    public func open(_ name: String) { happen("open", ["page": .string(name)]) }

    /// A row's control, with what it was set to; a sealed field's words go by `seal`.
    public func press(_ row: String, _ value: String = "") { happen("press", ["row": .string(row), "value": .string(value)]) }

    /// A sealed field's button: the script hears which row, and the words wait here for its yes.
    public func seal(_ row: String, _ text: String) { happen("press", ["row": .string(row)], sealing: (row, text)) }

    public func back() { happen("back") }
    public func close() { if page != nil { happen("close") } }

    /// The connection changed, the app is in front again or the computer changed a setting: the page reads again.
    public func returned() {
        if page != nil { happen(session.contact == "in-reach" ? "reached" : "look") }
    }

    // MARK: What the computer says

    private var facts: PhoneJSON {
        // Out of reach, nobody knows whether this phone may change things; the script sends nothing then.
        let may = session.canChange || session.contact != "in-reach"
        var facts: [String: PhoneJSON] = [
            "home": .string(session.mac.name), "canChange": .bool(may), "reached": .bool(session.contact == "in-reach"),
            "asksOwner": .bool(true), "changes": .array(session.homeChanges.map(PhoneJSON.string)),
            "answers": .object(answers), "refused": .object(refused), "now": .number(Date().timeIntervalSince1970 * 1000),
        ]
        if !may, let why = session.changeRefusal { facts["why"] = .string(why) }
        return .object(facts)
    }

    private func happen(_ type: String, _ fields: [String: PhoneJSON] = [:], sealing: (row: String, text: String)? = nil) {
        guard let words else { return }
        var event = fields
        event["type"] = .string(type)
        let fresh = UUID().uuidString
        event["fresh"] = .string(fresh)
        guard let out = try? words.page("settings", ["state": state, "event": .object(event), "facts": facts], as: Output.self) else { return }
        state = out.state
        page = out.view
        // Words are kept only for the change this very press started, so a yes never sends others in their place.
        if let sealing, state["pending"]["id"].text == fresh || state["asking"]["row"].text == sealing.row
            || out.effects.contains(where: { $0.do == "send" && $0.id == fresh }) { held = sealing }
        let sealed = held
        if held?.row != waitingRow { held = nil }
        for effect in out.effects { run(effect, sealed) }
    }

    /// The row whose change waits for a yes.
    private var waitingRow: String? { state["pending"]["row"].text ?? state["asking"]["row"].text }

    private func run(_ effect: Output.Effect, _ sealed: (row: String, text: String)?) {
        switch effect.do {
        case "confirm":
            guard let id = effect.id, let reason = effect.reason else { return }
            Task {
                let answer: String = switch await gate(reason) { case .yes: "yes"; case .no: "no"; case .noLock: "no-lock" }
                happen("confirmed", ["id": .string(id), "answer": .string(answer)])
            }
        case "send": if let id = effect.id { send(id, effect, sealed) }
        case "read": for read in effect.reads ?? [] { self.read(read) }
        default: break
        }
    }

    private func send(_ id: String, _ effect: Output.Effect, _ sealed: (row: String, text: String)?) {
        var args = effect.args ?? []
        if let row = effect.sealed { args = args.map { Self.filled($0, row, sealed?.row == row ? sealed?.text : nil) } }
        Task {
            var back: [String: PhoneJSON] = ["id": .string(id)]
            do {
                guard let request = effect.channel.flatMap(PhoneRequest.init(rawValue:)) else { throw PhoneError.invalidReply }
                let value = try await session.request(request, args: args.map { try $0.foundation }, as: PhoneJSON.self, waits: effect.long != true)
                if let name = effect.takes { take(name, value) }
                back["value"] = value
                back["ok"] = .bool(true)
            } catch {
                back["ok"] = .bool(false)
                switch error {
                case PhoneError.unavailable, PhoneError.unconfirmed: back["away"] = .bool(true)
                default: back["error"] = .string(error.localizedDescription)
                }
            }
            happen("sent", back)
        }
    }

    private func read(_ reading: Reading) {
        let turn = (asked[reading.as] ?? 0) + 1
        asked[reading.as] = turn
        Task {
            do {
                guard let request = PhoneRequest(rawValue: reading.channel) else { throw PhoneError.invalidReply }
                let value = try await session.request(request, args: (reading.args ?? []).map { try $0.foundation }, as: PhoneJSON.self)
                guard asked[reading.as] == turn else { return }
                take(reading.as, value)
            } catch PhoneError.unavailable {
                // The last answer stays, and the page reads again once the computer is back.
                return
            } catch {
                guard asked[reading.as] == turn else { return }
                refused[reading.as] = .string(error.localizedDescription)
            }
            happen("look")
        }
    }

    /// An answer takes its name over, from any read of it still on its way.
    private func take(_ name: String, _ value: PhoneJSON) {
        asked[name, default: 0] += 1
        answers[name] = value
        refused[name] = nil
    }

    /// The request with its one hole filled by what the field held; with nothing held, the hole stays and the computer refuses it.
    private static func filled(_ value: PhoneJSON, _ row: String, _ text: String?) -> PhoneJSON {
        switch value {
        case .object(let fields):
            if fields == [PhoneContract.sealedHole: .string(row)], let text { return .string(text) }
            return .object(fields.mapValues { filled($0, row, text) })
        case .array(let items): return .array(items.map { filled($0, row, text) })
        default: return value
        }
    }
}
