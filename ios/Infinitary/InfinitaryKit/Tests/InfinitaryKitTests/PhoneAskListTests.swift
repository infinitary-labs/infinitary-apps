import Foundation
import Testing
@testable import InfinitaryKit

/// INF-16976's approved plan, part 2: the Tasks tab's Your asks draws "part 1's rows from the same read", and "the
/// project filter, tag row and search narrow it as they narrow Tasks", search "also matching the words". These replay
/// the Mac board's own reading of one answer (`boardAsksOf`), which scripts/generate-phone-scene.ts records.
struct PhoneAskListTests {
    private struct Fixture: Decodable {
        let now: Double
        let board: PhoneBoard
        let asks: PhoneTaskAsks
        let readings: [Reading]
    }
    private struct Reading: Decodable {
        let name: String
        let query: String
        let project: String?
        let tag: String?
        let open: [String]
        let rows: [Row]
    }
    private struct Row: Decodable {
        let id: String; let words: String; let done: Int; let total: Int; let lines: [Line]
    }
    /// A task's line, or the fold's, which has `fold`, its count.
    private struct Line: Decodable, Equatable {
        var key: String?; var mark: String?; var note: String?; var folded: Bool?
        var fold: Int?; var open: Bool?; var keys: String?
    }

    @Test func yourAsksReadsAsTheMacsBoard() throws {
        let url = try #require(Bundle.module.url(forResource: "PhoneAskList.generated", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        #expect(fixture.readings.count == 10)
        for reading in fixture.readings {
            let list = PhoneAskList(read: fixture.asks, board: fixture.board, query: reading.query, tag: reading.tag,
                                    project: reading.project, open: Set(reading.open), now: fixture.now)
            #expect(list.rows.map(\.id) == reading.rows.map(\.id), "\(reading.name): the asks that show, newest first")
            for (row, want) in zip(list.rows, reading.rows) {
                #expect(row.words == want.words, "\(reading.name) \(want.id): its words")
                #expect([row.done, row.total] == [want.done, want.total], "\(reading.name) \(want.id): its done count")
                func line(_ line: PhoneAskList.TaskLine) -> Line {
                    Line(key: line.task.key, mark: line.status.mark, note: line.note, folded: line.folded)
                }
                let fold = row.fold.map { [Line(fold: $0.count, open: $0.open, keys: $0.keys)] } ?? []
                #expect(row.own.map(line) + fold + row.folded.map(line) == want.lines, "\(reading.name) \(want.id): its lines")
            }
        }
    }

    /// A first mate's computer that numbers each answer of Your asks; the sample home answers every other read.
    private final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, changes: [String]
        private let counted = NSLock()
        private var answers = 0
        var asked: Int { counted.withLock { answers } }
        init(changes: [String]) { self.changes = changes; socket = home.connect() }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "asks", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "changes": changes])
            } else if frame["channel"] as? String == PhoneRequest.asks.rawValue {
                let seq = counted.withLock { answers += 1; return answers }
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true,
                     "value": ["seq": seq, "at": 1797616361012, "asks": [], "tasks": [], "releases": [:]] as [String: Any]])
            } else { try await socket.send(message) }
        }
        func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    @MainActor private func session(_ computer: Computer) -> ReadOnlySession {
        ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                        phone: nil, sampleHome: nil, dialer: { computer })
    }

    @MainActor private func until(_ what: String, _ holds: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !holds() {
            try #require(ContinuousClock.now < deadline, "Never: \(what)")
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    /// The plan: "drawn from the same home read"; a release fact moves with no board push, so the computer says so.
    @MainActor @Test func yourAsksIsReadAgainWhenTheComputerSaysItMoved() async throws {
        let computer = Computer(changes: [PhoneContract.taskAsksRead])
        let session = session(computer)
        session.start()
        let following = Task { await session.followAsks() }
        defer { following.cancel(); session.stop() }
        try await until("the first answer") { session.taskAsks?.seq == 1 }
        #expect(session.homeListsAsks)
        computer.say(["t": "push", "seq": 1, "channel": "inf:event", "payload": ["type": "task_asks"]])
        try await until("the answer after the computer's word") { session.taskAsks?.seq == 2 }
    }

    /// The plan: "A home without the read shows no switch", and is never asked for what it lacks.
    @MainActor @Test func aComputerWithoutTheReadOffersNoSwitchAndIsNotAsked() async throws {
        let computer = Computer(changes: [])
        let session = session(computer)
        session.start()
        let following = Task { await session.followAsks() }
        defer { following.cancel(); session.stop() }
        var reads = 0
        // Followed after Your asks, so each of its reads comes behind one of theirs.
        let after = Task { await session.follow(poll: .milliseconds(100)) { reads += 1 } }
        defer { after.cancel() }
        try await until("the reads after contact") { reads > 2 }
        #expect(!session.homeListsAsks)
        #expect(computer.asked == 0)
    }
}
