import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// What the microphone needs of the screens around it (docs/ios.md, "Dictation that keeps listening"): a workspace another
/// computer's replaces lets go of the phone's sound, and the key never listens for a field a sheet covers.
@MainActor final class PhoneDictationWorkspaceTests: XCTestCase {
    private final class Sound: PhoneCallAudio {
        private(set) var hears = false, stops = 0
        func allowed() async -> Bool { true }
        func start(hear: @escaping @MainActor ([Float]) -> Void, lost: @escaping @MainActor () -> Void,
                   played: @escaping @MainActor (PhoneCallOutput) -> Void) async throws { hears = true }
        func play(_ pcm: Data, reply: String?) {}
        func played(_ reply: String) -> PhoneCallPlayed? { nil }
        func cut() {}
        func stop() { stops += 1 }
        var speaking: Bool { false }
        var level: Double { 0 }
    }
    private final class Link: PhoneDictationLink {
        var takesSpeech: Bool { true }
        func startDictation() async throws {}
        func writeSpeech(_ pcm: Data) async throws -> PhoneDictationAnswer { .words("") }
        func spokenPlace(_ field: PhoneSpokenField) -> PhoneDictation.Place? { nil }
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        var deadline = PhoneWaitDeadline(20)
        while !done() {
            if deadline.expired() { throw PhoneError.refused("Never saw: \(what)") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }
    private func window(_ root: UIViewController) throws -> UIWindow {
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.rootViewController = root
        window.makeKeyAndVisible()
        addTeardownBlock { @MainActor in window.isHidden = true; window.rootViewController = nil }
        return window
    }

    func testAnotherComputersWorkspaceEndsTheListening() async throws {
        let dictation = PhoneDictation(), sound = Sound(), link = Link(), field = PhoneSpokenField.reply(card: "harbour")
        dictation.link = link
        dictation.heard(PhoneDictationView(offered: true, modelReady: true))
        let host = UIHostingController(rootView: AnyView(Color.clear.modifier(PhoneDictationInWorkspace(dictation: dictation, context: PhoneMessageContext()))))
        _ = try window(host)
        try await until("the workspace's keys") { dictation.owns != nil }
        dictation.start(field, caret: nil, audio: sound)
        try await until("the phone listening") { sound.hears }
        host.rootView = AnyView(Color.black)
        try await until("the phone let go of its sound") { dictation.listening == nil && sound.stops == 1 }
    }

    func testTheKeyPassesAFieldASheetCovers() async throws {
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: "keys", deviceID: "keys", name: "Mac"), phone: try PhoneIdentity.loadOrCreate())
        let root = UIHostingController(rootView: PhoneDictateButton(session: session, field: .reply(card: "harbour"), text: ""))
        _ = try window(root)
        try await until("the reply's microphone") { PhoneDictationKey.Anchor.top?.rank == PhoneSpokenField.reply(card: "harbour").rank }
        let sheet = UIHostingController(rootView: AnyView(Color.black))
        root.present(sheet, animated: false)
        XCTAssertNil(PhoneDictationKey.Anchor.top, "The key listens for the reply under the sheet")
        sheet.rootView = AnyView(PhoneDictateButton(session: session, field: .message, text: ""))
        try await until("the sheet's own microphone") { PhoneDictationKey.Anchor.top?.rank == PhoneSpokenField.message.rank }
        root.dismiss(animated: false)
        try await until("the reply's microphone again") { PhoneDictationKey.Anchor.top?.rank == PhoneSpokenField.reply(card: "harbour").rank }
    }
}
