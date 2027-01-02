import Foundation
import Testing
@testable import InfinitaryKit

/// What the app adds to the computer's Settings pages (docs/ios.md, "Settings pages that change"): it asks the owner
/// once for each `confirm`, sends each request as the script gives it, fills a sealed row's hole with the field's words
/// and hands them to nothing else, keeps the newest reading, and says when an answer was lost. The script stand-in
/// answers from a list; the rules across every order are `phone-settings-rules.bounded.test.ts`'s. Android's
/// PhoneRowPagesTest reads the same.
@MainActor @Suite struct PhoneRowPagesTests {
    /// A first mate's computer that answers the cost limit itself; the sample home answers every other request.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let lock = NSLock()
        private var said: [(id: Any, channel: String, args: PhoneJSON)] = []
        init() { socket = home.connect() }

        func asked(_ request: PhoneRequest) -> [PhoneJSON] {
            lock.withLock { said.filter { $0.channel == request.rawValue }.map(\.args) }
        }
        /// Answers the one request still out for this channel.
        func answer(_ request: PhoneRequest, _ value: String) {
            guard let one = lock.withLock({ said.last { $0.channel == request.rawValue } }) else { return }
            say(["t": "result", "id": one.id, "ok": true, "value": value])
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "settings", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "changes": ["crew-approval"]])
            } else if let channel = frame["channel"] as? String,
                      [PhoneRequest.costLimit.rawValue, PhoneRequest.costLimitSet.rawValue].contains(channel) {
                let args = try PhoneJSON.read(frame["args"] ?? [])
                lock.withLock { said.append((frame["id"] ?? 0, channel, args)) }
            } else { try await socket.send(message) }
        }
        private func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    @MainActor final class Harness {
        let computer: Computer, session: ReadOnlySession
        private(set) var pages: PhoneRowPages!
        private(set) var reasons: [String] = []

        /// `says` is the script's answer by the event's type, as an expression over `event`; any other event does
        /// nothing. Everything the script was handed comes back as the page's title, the one way out of it.
        init(_ says: [String: String], answers: [PhoneBrowserGate.Answer] = [.yes]) async throws {
            let computer = Computer()
            self.computer = computer
            session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "harbor"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
            let table = says.map { "\"\($0.key)\":function(event){return \($0.value);}" }.joined(separator: ",")
            let script = """
            var says = {\(table)}, heard = [];
            var PhoneSettingsWords = {
              language: function () {},
              page: function (name, text) {
                var input = JSON.parse(text), event = input.event, out = (says[event.type] || function () { return {}; })(event);
                heard.push(input);
                return JSON.stringify({ state: out.state || {}, effects: out.effects || [],
                  view: { id: "page", title: JSON.stringify(heard), under: false, rows: [] } });
              },
            };
            """
            pages = PhoneRowPages(session: session, script: script, gate: { [weak self] reason in
                guard let self else { return .no }
                reasons.append(reason)
                return answers[reasons.count - 1]
            })
            session.start()
            try await until("The phone never reached the computer") { self.session.contact == "in-reach" && !self.session.awaitsAnswer }
        }
        var heard: [PhoneJSON] {
            guard let text = pages.page?.title, case .array(let all)? = try? JSONDecoder().decode(PhoneJSON.self, from: Data(text.utf8)) else { return [] }
            return all
        }
        func event(_ type: String) -> PhoneJSON? { heard.map { $0["event"] }.last { $0["type"].text == type } }
        func until(_ why: Comment, _ done: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !done() {
                try #require(ContinuousClock.now < deadline, why)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
    }

    private static let confirm = """
    {state:{pending:{id:event.fresh,row:"key"}},effects:[{do:"confirm",id:event.fresh,reason:"Save the key",sealed:"key"}]}
    """
    private static func saves(_ id: String, sealed: Bool = false) -> String {
        """
        {effects:[{do:"send",id:\(id),channel:"inf:settings:cost-limit:set",args:[{usd:{"\(PhoneContract.sealedHole)":"key"}}],takes:"cost"\(sealed ? ",sealed:\"key\"" : "")}]}
        """
    }

    @Test func aTypedKeyLeavesInItsOneRequestAfterTheOwnersYes() async throws {
        let t = try await Harness(["press": Self.confirm, "confirmed": Self.saves("event.id", sealed: true)])
        defer { t.session.stop() }
        t.pages.open("models")
        t.pages.seal("key", "the-key")
        try await t.until("The key never left") { !t.computer.asked(.costLimitSet).isEmpty }
        t.computer.answer(.costLimitSet, "kept")
        try await t.until("The answer never came back") { t.event("sent") != nil }
        #expect(t.reasons == ["Save the key"])
        #expect(t.event("confirmed")?["answer"].text == "yes")
        #expect(t.computer.asked(.costLimitSet) == [.array([.object(["usd": .string("the-key")])])])
        #expect(t.event("sent")?["ok"].flag == true)
        #expect(t.pages.page?.title.contains("the-key") == false, "The script never holds what was typed")
    }

    @Test func wordsFromAnEarlierPressNeverFillALaterChange() async throws {
        let t = try await Harness(["press": "event.row === \"key\" ? \(Self.confirm) : \(Self.saves("event.fresh", sealed: true))"], answers: [.no, .noLock])
        defer { t.session.stop() }
        t.pages.open("models")
        for answer in ["no", "no-lock"] {
            t.pages.seal("key", "the-key")
            try await t.until("The phone never said \(answer)") { t.event("confirmed")?["answer"].text == answer }
        }
        #expect(t.computer.asked(.costLimitSet).isEmpty)
        // The words went with their no: another change under the same row has nothing to fill its hole.
        t.pages.press("other")
        try await t.until("The other change never left") { !t.computer.asked(.costLimitSet).isEmpty }
        #expect(t.computer.asked(.costLimitSet) == [.array([.object(["usd": .object([PhoneContract.sealedHole: .string("key")])])])])
    }

    @Test func aChangesAnswerStandsOverAReadingAlreadyOnItsWay() async throws {
        let t = try await Harness(["open": #"{effects:[{do:"read",reads:[{as:"cost",channel:"inf:settings:cost-limit:get"}]}]}"#,
                                   "press": Self.saves("event.fresh")])
        defer { t.session.stop() }
        t.pages.open("models")
        try await t.until("The reading never left") { !t.computer.asked(.costLimit).isEmpty }
        t.pages.press("cost")
        try await t.until("The change never left") { !t.computer.asked(.costLimitSet).isEmpty }
        t.computer.answer(.costLimitSet, "new")
        try await t.until("The change was never answered") { t.event("sent") != nil }
        t.computer.answer(.costLimit, "old")
        try await t.until("The reading was never answered") { !t.session.awaitsAnswer }
        t.pages.back()
        #expect(t.heard.last?["facts"]["answers"]["cost"].text == "new")
    }

    @Test func aLostAnswerIsSaidAsLostAndSentOnce() async throws {
        let t = try await Harness(["press": Self.saves("event.fresh")])
        defer { t.session.stop() }
        t.pages.open("models")
        t.pages.press("cost")
        try await t.until("The change never left") { !t.computer.asked(.costLimitSet).isEmpty }
        t.computer.cancel(with: .goingAway, reason: nil)
        try await t.until("The phone never said the answer was lost") { t.event("sent") != nil }
        #expect(t.event("sent")?["away"].flag == true)
        #expect(t.event("sent")?["error"].text == nil)
        #expect(t.computer.asked(.costLimitSet).count == 1)
    }
}
