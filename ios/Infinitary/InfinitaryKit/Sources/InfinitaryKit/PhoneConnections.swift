import Foundation
import Observation

/// One step of connecting, signing in again to or disconnecting an integration, as the computer's script answers it
/// (src/renderer/src/settings/phoneIntegrations.ts, `PhoneConnectionStep`).
public struct PhoneConnectionStep: Decodable, Sendable, Equatable {
    /// One numbered step on another site, with its page or the value to copy there.
    public struct How: Decodable, Sendable, Equatable {
        public struct Copy: Decodable, Sendable, Equatable { public let label: String; public let value: String }
        public let text: String
        public let link: PhoneSignInStep.Page?
        public let copy: Copy?
    }
    public struct Form: Decodable, Sendable, Equatable {
        public struct Field: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let label: String
            public let hint: String?
            public let placeholder: String?
            public let value: String?
            public let secret: Bool
            public let optional: Bool?
        }
        public let fields: [Field]
        public let send: String
        public let sending: Bool
        /// The page whose return the one field takes, which goes there and nowhere else.
        public let returns: String?
    }
    /// What the integration may do without asking, which this phone shows and never changes.
    public struct Rules: Decodable, Sendable, Equatable {
        public struct Action: Decodable, Sendable, Equatable { public let label: String; public let rule: String }
        public struct Group: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let label: String
            public let rule: String
            public let note: String?
            public let actions: [Action]
        }
        public let title: String
        public let note: String
        public let groups: [Group]
    }
    public let id: String
    public let title: String
    public let lines: [String]
    public let problem: String?
    public let how: [How]
    public let choices: [PhoneSignInStep.Choice]
    public let form: Form?
    public let notes: [String]
    public let links: [PhoneSignInStep.Page]
    public let buttons: [PhoneSignInStep.Button]
    public let rules: Rules?
    public let waiting: String?
    public let foot: String?
}

/// The connections under Settings, Integrations, and what this phone may add (`PhoneConnectionsPage`).
public struct PhoneConnectionsPage: Decodable, Sendable, Equatable {
    public struct Row: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
        public let line: String
        public let tone: PhoneDotTone
        public let state: String
    }
    public struct Add: Decodable, Sendable, Equatable, Identifiable {
        public let what: String
        public let label: String
        public let note: String?
        public let off: Bool?
        public var id: String { what }
    }
    public let title: String
    public let rows: [Row]
    /// Why the computer can keep no sign-in now, and what fixes it.
    public let blocked: String?
    /// The same in a few words, for Google's row, which draws itself.
    public let notYet: String?
    /// Both only say that the computer has not answered yet whether it can keep one.
    public let checking: Bool?
    public let addTitle: String
    public let adds: [Add]
    /// Why this phone changes nothing here.
    public let unable: String?
}

/// Integrations from the phone (docs/ios.md, "Integrations from the phone"). The computer's script holds every rule
/// and sentence; this asks the owner's yes, carries requests, catches a browser's return for the one sign-in this phone
/// waits on, and puts a typed key into the one request its own submit led to. The sign-in runs and stays on the
/// computer. Everything here is in memory alone.
@MainActor @Observable public final class PhoneConnections {
    public private(set) var step: PhoneConnectionStep?
    public private(set) var listed: PhoneConnectionsPage?
    /// The sign-in's page, shown in a browser inside the app until the person closes it.
    public var page: URL?
    /// A pasted address is on its way.
    public private(set) var pasting = false

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let words: PhoneSettingsWords?
    @ObservationIgnored private let gate: PhoneSubscriptions.Gate
    @ObservationIgnored private var state: PhoneJSON = .null
    @ObservationIgnored private var view: PhoneJSON = .null
    @ObservationIgnored private var store: PhoneJSON = .null
    /// The store's readings by the order they were asked, so an older one that answers late never replaces a newer one.
    @ObservationIgnored private var storeAsked = 0
    @ObservationIgnored private var storeTold = 0
    @ObservationIgnored private var storeChanged = false
    @ObservationIgnored private var storeAgain: Task<Void, Never>?
    /// Typed keys by the submit that gave them, each let go as its request leaves or is not to be sent.
    @ObservationIgnored private var typed: [String: [String: String]] = [:]
    @ObservationIgnored private var waits = false
    @ObservationIgnored private var shownPage: PhoneSignInPage?
    @ObservationIgnored private var listeners: [PhoneSignInReturnListener] = []

    private struct Output: Decodable {
        struct Effect: Decodable {
            let `do`: String
            let id: String?
            let reason: String?
            let channel: String?
            let args: [PhoneJSON]?
            let url: String?
            let port: Int?
        }
        let state: PhoneJSON
        let step: PhoneConnectionStep?
        let waits: Bool
        let effects: [Effect]
    }

    public init(session: ReadOnlySession, words: PhoneSettingsWords?, gate: @escaping PhoneSubscriptions.Gate) {
        self.session = session
        self.words = words
        self.gate = gate
        session.onConnectionPage = { [weak self] page in self?.heard(page) ?? false }
        session.onConnectionEnded = { [weak self] id in self?.happen("ended", ["id": .string(id)]) }
        session.onIntegrations = { [weak self] view in self?.take(view: view) }
        session.onSignInStoreChanged = { [weak self] in self?.readStoreAgain() }
    }

    /// The names of what is connected, for the Settings list's own line.
    public var names: [String] { listed?.rows.map(\.name) ?? [] }
    public var sending: Bool { pasting || step?.form?.sending == true }

    // MARK: What the person does

    public func add(_ what: String) { happen("add", ["what": .string(what)]) }
    public func open(_ id: String) { happen("open", ["id": .string(id)]) }
    public func press(_ id: String) { happen("press", ["id": .string(id)]) }
    public func close() { if step != nil { happen("closed") } }

    /// The form's words. A secret's stays here under this submit's own name; an address goes to its one page.
    public func submit(_ values: [String: String]) {
        guard let form = step?.form, !sending else { return }
        if let page = form.returns {
            guard let address = form.fields.first.flatMap({ values[$0.id] }) else { return }
            paste(address, to: page)
            return
        }
        let secrets = form.fields.filter(\.secret).reduce(into: [String: String]()) { kept, field in
            let said = (values[field.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !said.isEmpty { kept[field.id] = said }
        }
        let open = form.fields.filter { !$0.secret }.reduce(into: [String: PhoneJSON]()) { $0[$1.id] = .string(values[$1.id] ?? "") }
        let fresh = UUID().uuidString
        typed[fresh] = secrets
        let asked = happen("typed", ["values": .object(open), "filled": .array(secrets.keys.sorted().map(PhoneJSON.string))], fresh: fresh)
        if !asked { typed[fresh] = nil }
    }

    // MARK: What the computer says

    /// Reads the connections and whether a sign-in can be kept there, each drawn as it answers, since a server's store
    /// can take half a minute. One out of reach keeps the last reading.
    public func read() async {
        async let store: Void = readStore()
        if let view = await ask(.integrations), !Task.isCancelled { self.view = view }
        look()
        await store
    }

    private func readStore() async {
        guard session.homeConnectsFromPhones else { return }
        storeAsked += 1
        let asked = storeAsked
        let said = await ask(.signInStore, waits: false)
        guard !Task.isCancelled, asked >= storeTold else { return }
        if let said { store = said["store"]; storeTold = asked }
        // A computer that could not say is not still being asked.
        else if store == .null, session.contact == "in-reach" { store = .string("unavailable") }
        look()
    }

    /// The computer's Secrets changed, as when its keyring is opened from this phone with Settings left open. One reading
    /// is out at a time, and changes heard meanwhile lead to one more.
    private func readStoreAgain() {
        guard storeAsked > 0 else { return }
        storeChanged = true
        guard storeAgain == nil else { return }
        storeAgain = Task { [weak self] in
            while let self, self.storeChanged { self.storeChanged = false; await self.readStore() }
            self?.storeAgain = nil
        }
    }

    private func take(view: PhoneJSON) { self.view = view; look() }

    private func look() {
        if step != nil || state != .null { happen("look") }
        build()
    }

    /// The connection changed, or the app is in front again: how a waiting sign-in ended is read from the computer.
    public func returned() {
        if state != .null { happen(session.contact == "in-reach" ? "reached" : "look") }
        build()
    }

    private func build() {
        listed = (try? words?.page("connections", ["facts": facts], as: PhoneConnectionsPage.self)) ?? listed
    }

    private var facts: PhoneJSON {
        let away = session.contact != "in-reach"
        return .object([
            "home": .string(session.mac.name),
            "takes": .bool(session.homeConnectsFromPhones || away), "canChange": .bool(session.canChange || away),
            "reached": .bool(!away), "view": view, "store": store,
        ])
    }

    /// Answers whether this event asked its owner.
    @discardableResult
    private func happen(_ type: String, _ fields: [String: PhoneJSON] = [:], fresh: String = UUID().uuidString) -> Bool {
        guard let words else { return false }
        var event = fields
        event["type"] = .string(type)
        event["fresh"] = .string(fresh)
        guard let out = try? words.page("connection", ["state": state, "event": .object(event), "facts": facts], as: Output.self) else { return false }
        state = out.state
        step = out.step
        waits = out.waits
        if step == nil { page = nil; typed = [:] }
        for effect in out.effects { run(effect) }
        return out.effects.contains { $0.do == "confirm" && $0.id == fresh }
    }

    private func run(_ effect: Output.Effect) {
        switch effect.do {
        case "confirm":
            guard let id = effect.id, let reason = effect.reason else { return }
            Task {
                let answer: String = switch await gate(reason) { case .yes: "yes"; case .no: "no"; case .noLock: "no-lock" }
                if answer != "yes" { typed[id] = nil }
                happen("confirmed", ["id": .string(id), "answer": .string(answer)])
                // A yes that came after the person left sends nothing.
                typed[id] = nil
            }
        case "send":
            guard let id = effect.id, let request = effect.channel.flatMap(PhoneRequest.init(rawValue:)) else { return }
            let secrets = typed.removeValue(forKey: id) ?? [:]
            send(id, request, (effect.args ?? []).map { $0.filling(secrets) })
        case "page":
            guard let id = effect.id, let port = effect.port.flatMap(UInt16.init(exactly:)), let url = effect.url.flatMap(URL.init(string:)) else { return }
            listen(PhoneSignInPage(url: url, id: id, port: port))
        case "show": page = shownPage?.url
        case "unlisten": unlisten()
        case "refresh": Task { await read() }
        default: break
        }
    }

    private func send(_ id: String, _ request: PhoneRequest, _ args: [PhoneJSON]) {
        // A sign-in waits on the person's browser, which never counts as a computer that stopped answering.
        let onPerson = [PhoneRequest.integrationAdd, .integrationSignInAgain].contains(request)
        Task {
            var back: [String: PhoneJSON] = ["id": .string(id)]
            do {
                back["value"] = try await session.request(request, args: args.map { try $0.foundation }, as: PhoneJSON.self, waits: !onPerson)
                back["ok"] = .bool(true)
            } catch {
                back["ok"] = .bool(false)
                back.merge(PhoneSubscriptions.failure(error)) { $1 }
            }
            happen("sent", back)
        }
    }

    private func ask(_ request: PhoneRequest, waits: Bool = true) async -> PhoneJSON? {
        try? await session.request(request, as: PhoneJSON.self, waits: waits)
    }

    // MARK: The browser's return

    /// Answers whether this phone's own sign-in waits for a page, so Google's row leaves it alone.
    private func heard(_ page: PhoneSignInPage) -> Bool {
        guard waits else { return false }
        happen("page", ["id": .string(page.id), "url": .string(page.url.absoluteString), "port": .number(Double(page.port))])
        return true
    }

    private func listen(_ page: PhoneSignInPage) {
        unlisten()
        shownPage = page
        Task {
            let back: PhoneSignInReturnListener.HandBack = { [weak self, session] path in
                let answer = await session.handSignInBack(id: page.id, address: path)
                await self?.returned(page.id, pasted: false, ["status": .number(Double(answer.status)), "away": .bool(answer.status == 502)])
                return answer
            }
            // A service may send the browser to `localhost`, which can be either of these.
            let first = await PhoneSignInReturnListener.start(port: page.port, handBack: back)
            let second = first == nil ? nil : await PhoneSignInReturnListener.start(port: page.port, host: "::1", handBack: back)
            let started = [first, second].compactMap { $0 }
            guard shownPage?.id == page.id else { started.forEach { $0.stop() }; return }
            listeners = started
            happen("listening", ["id": .string(page.id), "ok": .bool(first != nil)])
            if !PhoneSignInReturnListener.isolated { self.page = page.url }
        }
    }

    private func unlisten() {
        listeners.forEach { $0.stop() }
        listeners = []; shownPage = nil; page = nil
    }

    private func returned(_ id: String, pasted: Bool, _ fields: [String: PhoneJSON]) {
        var said = fields
        said["id"] = .string(id); said["pasted"] = .bool(pasted)
        happen("returned", said)
    }

    /// Hands the address the browser ended on to the computer, which passes it to that page's waiting sign-in once.
    private func paste(_ address: String, to page: String) {
        pasting = true
        Task {
            defer { pasting = false }
            do {
                let answer = try await session.request(.signInReturn, args: [["id": page, "address": address.trimmingCharacters(in: .whitespacesAndNewlines)]],
                                                       as: PhoneSignInAnswer.self)
                returned(page, pasted: true, ["status": .number(Double(answer.status))])
            } catch {
                let failed = PhoneSubscriptions.failure(error)
                // A refusal came from the computer, so only an unanswered request is away.
                returned(page, pasted: true, failed["away"] == nil ? ["status": .number(400)] : failed)
            }
        }
    }
}

extension PhoneJSON {
    /// The same value with each `{ "$typed": field }` replaced by what was typed into that field.
    func filling(_ secrets: [String: String]) -> PhoneJSON {
        switch self {
        case .object(let fields):
            if fields.count == 1, let field = fields["$typed"]?.text { return secrets[field].map(PhoneJSON.string) ?? .null }
            return .object(fields.mapValues { $0.filling(secrets) })
        case .array(let values): return .array(values.map { $0.filling(secrets) })
        default: return self
        }
    }
}
