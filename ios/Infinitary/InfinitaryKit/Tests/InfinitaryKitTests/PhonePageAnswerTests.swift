import Foundation
import JavaScriptCore
import Testing
@testable import InfinitaryKit

/// A page is handed exactly the value the computer answered. The iPhone hands it over as JSON text
/// (`ReadOnlySession.panelAskText`), so the page's own parser reads both the computer's words and the phone's, here as
/// there, and the two values are compared member by member.
@MainActor @Suite struct PhonePageAnswerTests {
    private nonisolated static let seed: UInt64 = 25_371
    private nonisolated static let cases = 400

    /// A computer that serves panels and answers one read of a page with `answer`; the sample home answers the rest, the first reads of the phone among them.
    private final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        var answer = "null"
        init() { socket = home.connect() }

        /// The first push after the welcome.
        func push(_ channel: String, _ payload: String) {
            socket.deliver("{\"t\":\"push\",\"seq\":1,\"channel\":\"\(channel)\",\"payload\":\(payload)}")
        }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            guard frame["channel"] as? String == PhonePanelRequest.knowledgeGraph.rawValue, let id = frame["id"] as? Int else {
                return try await socket.send(message)
            }
            socket.deliver("{\"t\":\"result\",\"id\":\(id),\"ok\":true,\"value\":\(answer)}")
        }

        func receive() async throws -> URLSessionWebSocketTask.Message {
            let message = try await socket.receive()
            guard case .string(let text) = message,
                  var frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                  frame["t"] as? String == "welcome" else { return message }
            frame["changes"] = [PhonePanelRequest.change]
            return .string(String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self))
        }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    /// JSON as a computer writes it: the fields of a board and the words, numbers and nesting people's records hold.
    private struct Writer {
        var random = JoinTextCases.Seeded(state: PhonePageAnswerTests.seed)
        static let words = ["", "Chart sounding 12", "__proto__", "json", "value", "a\\\"quote\\\" and \\\\ slash", "line\\nbreak\\ttab", "\\u0000\\u001f",
                            "海図 ⚓️", "👩‍🚀", "\\ud83d\\ude80", "e\\u0301 and é", "\\u2028\\u2029", "</script>", "مرحبا", "{\\\"t\\\":1}"]
        static let numbers = ["0", "-1", "2147483648", "9007199254740991", "-9007199254740991", "1767225600000", "0.1", "-3.5", "1e-7", "6.02e23",
                              "0.30000000000000004", "1.7976931348623157e308", "5e-324"]

        mutating func value(_ depth: Int) -> String {
            switch random.below(depth > 0 ? 8 : 5) {
            case 0: return "null"
            case 1: return random.below(2) == 0 ? "true" : "false"
            case 2: return Self.numbers[random.below(Self.numbers.count)]
            case 3, 4: return "\"\(Self.words[random.below(Self.words.count)])\""
            case 5: return "[" + (0..<random.below(5)).map { _ in value(depth - 1) }.joined(separator: ",") + "]"
            default:
                var names = Set<String>()
                for _ in 0..<random.below(6) { names.insert(Self.words[random.below(Self.words.count)]) }
                // Two spellings of one name would be one member twice.
                names.subtract(["e\\u0301 and é"])
                return "{" + names.sorted().map { "\"\($0)\":\(value(depth - 1))" }.joined(separator: ",") + "}"
            }
        }
    }

    private static let same = """
        (function same(one, other) {
          if (one === null || typeof one !== "object") return Object.is(one, other);
          if (other === null || typeof other !== "object" || Array.isArray(one) !== Array.isArray(other)) return false;
          const names = Object.keys(one);
          return names.length === Object.keys(other).length && names.every((name) => Object.hasOwn(other, name) && same(one[name], other[name]));
        })
        """

    /// A phone in reach of `computer`, which serves it its panels.
    private func joined(_ computer: Computer) async throws -> ReadOnlySession {
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        try await until("the computer in reach") { session.servesPanels && session.contact == "in-reach" }
        return session
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            try #require(ContinuousClock.now < deadline, "Never saw \(what)")
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    /// One update reaches the panels and every open card that reads live as one push, whose text is then written once for
    /// them all: the same bytes in memory, not equal ones.
    @Test(.timeLimit(.minutes(1))) func anUpdateIsOnePushForEveryPageThatHearsIt() async throws {
        let computer = Computer()
        let session = try await joined(computer)
        defer { session.stop() }
        var heard: [PhonePanelPush] = []
        session.onPanelPush = { heard += $0 }
        for _ in 0..<2 { _ = session.hearReads(push: { heard.append($0) }, resync: {}) }
        computer.push("inf:cards", #"[{"id":"card-1","author":"firstmate","title":"Chart the sounding","body":"<p>Twelve fathoms.</p>","actions":[]}]"#)
        try await until("the card list") { !heard.isEmpty }
        #expect(heard.count == 3)
        let places = heard.map { push in push.written.utf8.withContiguousStorageIfAvailable { $0.baseAddress } }
        #expect(places.allSatisfy { $0 != nil && $0 == places[0] })
    }

    @Test(.timeLimit(.minutes(1))) func aPageIsHandedExactlyWhatTheComputerAnswered() async throws {
        let computer = Computer()
        let session = try await joined(computer)
        defer { session.stop() }
        let page = try #require(JSContext())
        let same = try #require(page.evaluateScript(Self.same))
        let parse = try #require(page.evaluateScript("JSON.parse"))
        var writer = Writer()
        for index in 0..<Self.cases {
            computer.answer = writer.value(index % 6)
            let text = try await session.panelAskText(.knowledgeGraph, [])
            let answered = try #require(parse.call(withArguments: [computer.answer])), handed = try #require(parse.call(withArguments: [text]))
            #expect(page.exception == nil)
            #expect(same.call(withArguments: [answered, handed])?.toBool() == true, "Case \(index): \(computer.answer) reached the page as \(text)")
        }
    }
}
