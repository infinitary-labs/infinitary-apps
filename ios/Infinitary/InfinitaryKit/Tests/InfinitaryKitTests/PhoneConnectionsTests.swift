import Foundation
import Testing
@testable import InfinitaryKit

/// What the app adds to the computer's own steps (docs/ios.md, "Integrations from the phone"): it asks the owner once
/// for each `confirm`, puts a typed key into the one request its own submit led to and never into the script, hands a
/// pasted address to the one page its form names, and leaves a page it does not wait for to Google's row. What each
/// step says is `phoneIntegrations.test.ts`'s, and the rules across every order
/// `phone-integration-rules.bounded.test.ts`'s. Android's PhoneConnectionsTest reads the same.
@MainActor @Suite struct PhoneConnectionsTests {
    /// A first mate's computer that answers the integration requests itself; the sample home answers every other read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let lock = NSLock()
        private var said: [(channel: String, args: PhoneJSON)] = []
        private var stores: [Any] = []
        init() { socket = home.connect() }

        func asked(_ request: PhoneRequest) -> [PhoneJSON] {
            lock.withLock { said.filter { $0.channel == request.rawValue }.map(\.args) }
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            let own: [String: Any] = [PhoneRequest.integrations.rawValue: ["integrations": []],
                                      PhoneRequest.integrationDiscord.rawValue: ["view": ["integrations": []]],
                                      PhoneRequest.signInReturn.rawValue: ["status": 400, "page": ""]]
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "sign-ins", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "changes": [PhoneContract.phoneIntegrations]])
            } else if frame["channel"] as? String == PhoneRequest.signInStore.rawValue {
                lock.withLock { stores.append(frame["id"] ?? 0) }
            } else if let channel = frame["channel"] as? String, let value = own[channel] {
                let args = try PhoneJSON.read(frame["args"] ?? [])
                lock.withLock { said.append((channel, args)) }
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": value])
            } else { try await socket.send(message) }
        }
        /// What the computer can keep, answered only now; nil is a computer that could not say.
        func answerStore(_ store: String?, newest: Bool = false) {
            let asks = lock.withLock { () -> [Any] in
                if newest { return stores.popLast().map { [$0] } ?? [] }
                defer { stores = [] }
                return stores
            }
            for id in asks {
                if let store { say(["t": "result", "id": id, "ok": true, "value": ["store": store]]) }
                else { say(["t": "result", "id": id, "ok": false, "error": ["code": "ERROR", "message": "No answer"]]) }
            }
        }
        /// How many times the store was asked for and is not yet answered.
        var storesWaiting: Int { lock.withLock { stores.count } }
        func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    @MainActor final class Harness {
        let computer: Computer, session: ReadOnlySession
        private(set) var connections: PhoneConnections!
        private(set) var reasons: [String] = []
        private(set) var googles: [String] = []

        /// `says` is what the script answers by the event's type, where "$fresh" is that event's own name and "$first"
        /// the first submit's. The step's own line carries every event so far, the one way out of the script.
        init(_ says: [String: String], answers: [PhoneBrowserGate.Answer] = [.yes]) async throws {
            let computer = Computer()
            self.computer = computer
            session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "harbor"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
            let table = says.map { "\"\($0.key)\":\(Self.quoted($0.value))" }.joined(separator: ",")
            let script = """
            var says = {\(table)}, heard = [], first = null, step = null;
            var PhoneSettingsWords = {
              language: function () {},
              page: function (name, input) {
                if (name !== "connection") {
                  var facts = JSON.parse(input).facts;
                  return JSON.stringify({ title: JSON.stringify([!!facts.view, facts.store]), rows: [], addTitle: "Add", adds: [] });
                }
                var event = JSON.parse(input).event;
                if (event.type === "look") { event = { type: "look" }; } else { heard.push(event); }
                if (event.type === "typed" && !first) first = event.fresh;
                var out = JSON.parse((says[event.type] || "{}").split("$fresh").join(event.fresh).split("$first").join(first));
                if (out.step) step = Object.assign({ id: "s", title: "Connect", lines: [], how: [], choices: [], notes: [], links: [], buttons: [] }, out.step);
                if (step) step.lines = [JSON.stringify(heard)];
                return JSON.stringify({ state: { at: "flow" }, step: step, waits: out.waits === true, effects: out.effects || [] });
              },
            };
            """
            session.onSignInPage = { [weak self] page in self?.googles.append(page.id) }
            connections = PhoneConnections(session: session, words: PhoneSettingsWords(script: script), gate: { [weak self] reason in
                guard let self else { return .no }
                reasons.append(reason)
                return answers[reasons.count - 1]
            })
            session.start()
            try await until("The phone never reached the computer") { self.session.contact == "in-reach" && !self.session.awaitsAnswer }
        }
        private static func quoted(_ text: String) -> String {
            String(decoding: (try? JSONEncoder().encode(text)) ?? Data(), as: UTF8.self)
        }
        var heard: String { connections.step?.lines.first ?? "" }
        func events(_ type: String) -> [PhoneJSON] {
            ((try? JSONDecoder().decode(PhoneJSON.self, from: Data(heard.utf8)))?.list ?? []).filter { $0["type"].text == type }
        }
        func until(_ why: Comment, _ done: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !done() {
                try #require(ContinuousClock.now < deadline, why)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
    }

    private static let asksForToken = """
    {"step":{"form":{"fields":[{"id":"token","label":"Bot token","secret":true},{"id":"name","label":"Name","secret":false}],\
    "send":"Connect","sending":false}}}
    """
    private static let confirm = #"{"effects":[{"do":"confirm","id":"$fresh","reason":"Connect Discord on harbor"}]}"#
    private static func send(_ id: String) -> String {
        #"{"effects":[{"do":"send","id":"\#(id)","channel":"inf:integrations:discord","args":[{"ask":"add","token":{"$typed":"token"}}]}]}"#
    }

    @Test func aTypedKeyGoesOnlyIntoTheRequestItsOwnerConfirmed() async throws {
        let t = try await Harness(["add": Self.asksForToken, "typed": Self.confirm, "confirmed": Self.send("$first")])
        defer { t.session.stop() }
        t.connections.add("discord")
        t.connections.submit(["token": " the-key ", "name": "Bot"])
        try await t.until("The answer never came back") { !t.events("sent").isEmpty }
        #expect(t.reasons == ["Connect Discord on harbor"])
        #expect(t.computer.asked(.integrationDiscord) == [.array([.object(["ask": .string("add"), "token": .string("the-key")])])])
        #expect(t.events("typed").first?["filled"] == .array([.string("token")]))
        #expect(t.events("typed").first?["values"] == .object(["name": .string("Bot")]))
        #expect(!t.heard.contains("the-key"), "The script never holds what was typed")
    }

    @Test func aKeyIsGoneOnceItsOwnerSaidNo() async throws {
        let t = try await Harness(["add": Self.asksForToken, "typed": Self.confirm, "press": Self.send("$first")], answers: [.no])
        defer { t.session.stop() }
        t.connections.add("discord")
        t.connections.submit(["token": "the-key", "name": ""])
        try await t.until("The phone never said no") { !t.events("confirmed").isEmpty }
        #expect(t.events("confirmed").first?["answer"].text == "no")
        t.connections.press("late")
        try await t.until("The late request never left") { !t.computer.asked(.integrationDiscord).isEmpty }
        #expect(t.computer.asked(.integrationDiscord) == [.array([.object(["ask": .string("add"), "token": .null])])])
    }

    @Test func aPastedAddressGoesToThePageItsFormNames() async throws {
        let t = try await Harness(["add": """
        {"step":{"form":{"fields":[{"id":"address","label":"Address","secret":false}],"send":"Send","sending":false,"returns":"page-1"}}}
        """])
        defer { t.session.stop() }
        t.connections.add("linear")
        t.connections.submit(["address": "http://127.0.0.1:1/?code=c"])
        try await t.until("The phone never said how it went") { !t.events("returned").isEmpty }
        #expect(t.computer.asked(.signInReturn) == [.array([.object(["id": .string("page-1"), "address": .string("http://127.0.0.1:1/?code=c")])])])
        #expect(t.events("returned").first?["id"].text == "page-1")
        #expect(t.events("returned").first?["status"] == .number(400))
        #expect(t.events("typed").isEmpty, "The script never holds the address")
    }

    @Test func aPageIsGooglesUnlessThisWaitsForOne() async throws {
        let t = try await Harness(["add": #"{"step":{},"waits":true}"#, "page": #"{"waits":true}"#])
        defer { t.session.stop() }
        func page(_ id: String, seq: Int) {
            t.computer.say(["t": "push", "seq": seq, "channel": "inf:app:sign-in-page",
                            "payload": ["url": "https://linear.app/authorize", "id": id, "port": 53682]])
        }
        page("google", seq: 1)
        try await t.until("Google's row never heard its page") { t.googles == ["google"] }
        t.connections.add("linear")
        page("linear", seq: 2)
        try await t.until("The page never reached the script") { !t.events("page").isEmpty }
        #expect(t.events("page").first?["id"].text == "linear")
        #expect(t.googles == ["google"])
    }

    /// A server's secret store can take half a minute to answer, which holds up nothing else the page shows.
    @Test func theConnectionsAreDrawnWhileTheStoreIsStillRead() async throws {
        let t = try await Harness([:])
        defer { t.session.stop() }
        Task { await t.connections.read() }
        try await t.until("The connections waited for the store") { t.connections.listed?.title == "[true,null]" }
        try await t.until("A computer that could not say is still being asked") {
            t.computer.answerStore(nil)
            return t.connections.listed?.title == #"[true,"unavailable"]"#
        }
        Task { await t.connections.read() }
        try await t.until("The late answer was never taken") {
            t.computer.answerStore("ready")
            return t.connections.listed?.title == #"[true,"ready"]"#
        }
    }

    /// A keyring opened from this phone's Secrets approvals, with Settings left open behind it.
    @Test func theStoreIsReadAgainOnceTheComputersSecretsChanged() async throws {
        let t = try await Harness([:])
        defer { t.session.stop() }
        Task { await t.connections.read() }
        try await t.until("The store was never asked for") { t.computer.storesWaiting == 1 }
        t.computer.say(["t": "push", "seq": 1, "channel": "inf:secrets:changed", "payload": [String: Any]()])
        try await t.until("The change never led to another reading") { t.computer.storesWaiting == 2 }
        t.computer.answerStore("ready", newest: true)
        try await t.until("The new answer was never taken") { t.connections.listed?.title == #"[true,"ready"]"# }
        t.computer.answerStore("no-keyring-typed")
        let _: PhoneJSON = try await t.session.request(.integrations, as: PhoneJSON.self)
        for _ in 0..<20 { await Task.yield() }
        #expect(t.connections.listed?.title == #"[true,"ready"]"#, "An older answer that comes late changes nothing")
    }
}
