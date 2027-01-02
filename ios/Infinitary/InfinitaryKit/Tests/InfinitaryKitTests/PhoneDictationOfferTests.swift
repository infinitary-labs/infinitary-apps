import Foundation
@testable import InfinitaryKit
import Testing

/// Which computers a phone offers its microphone for: those whose welcome lists the change, asked once in reach.
@MainActor struct PhoneDictationOfferTests {
    /// A first mate's computer that says it writes speech to any phone that asks. `lists` puts the change in its welcome.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let lists: Bool, home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let lock = NSLock()
        private var questions = 0
        var asked: Int { lock.withLock { questions } }
        init(lists: Bool) { self.lists = lists; socket = home.connect() }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["t"] as? String == "hello" {
                try say(["t": "welcome", "epoch": UUID().uuidString, "seq": 0, "catchUp": "reload", "access": "full",
                         "protocolVersion": PhoneContract.version, "changes": lists ? [PhoneContract.phoneDictation] : []])
            } else if frame["channel"] as? String == PhoneRequest.phoneDictation.rawValue {
                lock.withLock { questions += 1 }
                try say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["offered": true, "model": ["ready": true]]])
            } else { try await socket.send(message) }
        }
        private func say(_ frame: [String: Any]) throws {
            socket.deliver(String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    // The goal's "Hide the microphone where the computer cannot dictate": one from before the change, also right after one that can.
    @Test func aComputerFromBeforeTheChangeOffersNoMicrophone() async throws {
        let computers = [Computer(lists: false), Computer(lists: true), Computer(lists: false)]
        var dials = computers[...]
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { dials.popFirst() ?? Computer(lists: false) })
        session.start()
        defer { session.stop() }
        for (index, writes) in [false, true, false].enumerated() {
            let deadline = ContinuousClock.now + .seconds(20)
            while dials.count != 2 - index || session.contact != "in-reach" || (writes && computers[index].asked == 0) {
                try #require(ContinuousClock.now < deadline, "Never reached computer \(index)")
                try await Task.sleep(for: .milliseconds(1))
            }
            // Answers come in order, so once this one is read the answer about speech has been too.
            _ = try await session.ask(.thread, [.string("sample-photo")])
            #expect(session.offersDictation == writes, "The microphone at computer \(index)")
            #expect(computers[index].asked == (writes ? 1 : 0), "Asked of computer \(index)")
            computers[index].cancel(with: .goingAway, reason: nil)
        }
    }
}
