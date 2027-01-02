import Foundation
import Synchronization
import Testing
@testable import InfinitaryKit

/// INF-26665: "an iPhone or iPad no longer stalls on loading the computer's Settings script each time it connects":
/// "load it once, and keep the load off the main thread where it can be".
@MainActor @Suite struct PhoneSettingsWordsTests {
    private struct Said: Decodable { let said: String }

    @Test func theScriptLoadsOnceOffTheMainThreadAndAnEarlyPageWaitsForIt() throws {
        let reads = Mutex<[Bool]>([]), hold = DispatchSemaphore(value: 0)
        let words = PhoneSettingsWords(script: {
            #expect(hold.wait(timeout: .now() + 20) == .success, "Making the words waited for their load")
            reads.withLock { $0.append(Thread.isMainThread) }
            return "var PhoneSettingsWords = { page: function (name) { return JSON.stringify({ said: name }) } }"
        }())
        #expect(reads.withLock { $0 } == [])
        hold.signal()
        #expect(try words.page("usage", [:], as: Said.self).said == "usage")
        #expect(try words.page("projects", [:], as: Said.self).said == "projects")
        #expect(reads.withLock { $0 } == [false])
    }

    @Test func aScriptThatDoesNotLoadBuildsNoPage() {
        for script in [nil, "var PhoneSettingsWords = {", "var PhoneSettingsWords = {}"] {
            let words = PhoneSettingsWords(script: script)
            #expect(throws: PhoneError.self) { try words.page("usage", [:], as: Said.self) }
        }
    }
}
