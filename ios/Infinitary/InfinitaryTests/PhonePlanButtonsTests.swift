import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// A plan card's dimmed buttons on the shown Home (docs/ios.md, "A dimmed button"). The ask: "a tap shows the reason and
/// sends nothing", "still reachable by VoiceOver". The card is the saved one the computer sends (`PhonePlanCards.json`); the
/// computer is the sample's, which takes the menus and keeps every press it hears.
@MainActor
final class PhonePlanButtonsTests: XCTestCase {
    func testCritiqueIsOffWithItsReasonWhileOneRuns() async throws {
        let plan = try await ShownPlan("critiquing")
        defer { plan.close() }
        let why = "A critique is running. This card comes back with what it finds."
        for id in ["card-action-critique", "review-model-critique"] {
            let half = try await plan.button(id)
            XCTAssertTrue(half.isAccessibilityElement && half.isEnabled, "\(id): VoiceOver reaches it")
            XCTAssertEqual(half.accessibilityValue, why, id)
            XCTAssertNil(half.menu, "\(id): a long press opens no menu")
            half.performPrimaryAction()
            try await plan.says(why, picture: id)
            try await plan.closeReason()
        }
        XCTAssertEqual(plan.home.presses, [])
    }

    func testAnApprovalWithNothingToSetStillPressesBesideItsDimmedArrow() async throws {
        let plan = try await ShownPlan("steps")
        defer { plan.close() }
        let why = "This starts no crewmate, so there is nothing to set."
        let arrow = try await plan.button("build-menu-approve")
        XCTAssertTrue(arrow.isAccessibilityElement && arrow.isEnabled, "VoiceOver reaches the arrow")
        XCTAssertEqual(arrow.accessibilityValue, why)
        arrow.performPrimaryAction()
        try await plan.says(why, picture: "build-menu-approve")
        try await plan.closeReason()
        XCTAssertEqual(plan.home.presses, [])

        let approve = try await plan.button("card-action-approve")
        XCTAssertNotEqual(approve.accessibilityValue, why)
        XCTAssertNil(approve.menu, "A long press on the words opens no menu")
        let words = try XCTUnwrap(approve as? PhoneMenuPress.Button)
        XCTAssertTrue(words.gestureRecognizers?.contains(words.holding) == true, "A finger on the words reaches the long press")
        XCTAssertTrue(words.holding.isEnabled && words.holding.cancelsTouchesInView, "A long press never presses as it lifts")
        words.isHighlighted = true
        words.holds(BegunHold())
        XCTAssertFalse(words.isHighlighted, "A held approval goes back to its full color")
        try await plan.says(why, picture: "card-action-approve-held")
        try await plan.closeReason()
        XCTAssertEqual(plan.home.presses, [])
        approve.performPrimaryAction()
        try await plan.wait("the computer hears the approval") { plan.home.presses == ["approve"] }
    }
}

/// A long press as it begins to hold, which no touch in a hosted test makes.
private final class BegunHold: UILongPressGestureRecognizer {
    override var state: UIGestureRecognizer.State { get { .began } set {} }
}

/// The saved plan card `name` on a shown Home.
@MainActor
final class ShownPlan {
    let home: PlanHome
    let window: UIWindow
    private let session: ReadOnlySession
    private let reader: AccessibilityReader
    private let name: String

    init(_ name: String) async throws {
        self.name = name
        // SwiftUI makes its accessibility elements only for a reader, which this switch says is there.
        reader = try XCTUnwrap(AccessibilityReader(), "The simulator has no accessibility switch")
        let file = try XCTUnwrap(Bundle(for: PhonePlanButtonsTests.self).url(forResource: "PhonePlanCards", withExtension: "json"))
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let home = PlanHome(card: try XCTUnwrap(saved[name] as? [String: Any]))
        self.home = home
        session = ReadOnlySession(mac: home.sample.mac, phone: nil, sampleHome: nil, dialer: { PlanSocket(home) })
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        reader.turn(on: true)
        session.start()
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            PhoneWorkspace(session: session, tasks: nil as EmptyView?, composer: MessageComposer(session: session))
        })
        window.makeKeyAndVisible()
    }

    func close() {
        // Out of the scene too, or the next window test fails with an InvalidTransition (PhoneCardDeckPlaceTests).
        window.isHidden = true; window.rootViewController = nil; window.windowScene = nil
        session.stop()
        reader.turn(on: false)
    }

    /// A half of a button once the card's body has drawn, which is when it takes a press.
    func button(_ identifier: String) async throws -> UIButton {
        try await wait("\(identifier) takes a press") { self.find(identifier)?.isEnabled == true }
        return try XCTUnwrap(find(identifier))
    }

    func says(_ words: String, picture: String) async throws {
        try await wait("the reason shows") { self.window.heard().contains { $0.label == words } }
        // The words grow out of the button, so the picture waits for them to rest.
        try await Task.sleep(for: .seconds(0.6))
        let kept = XCTAttachment(image: window.picture().image)
        kept.name = "\(name)-\(picture)"; kept.lifetime = .keepAlways
        XCTContext.runActivity(named: kept.name!) { $0.add(kept) }
    }

    func closeReason() async throws {
        let shown = try XCTUnwrap(window.rootViewController?.presentedViewController, "The reason is a popover")
        await withCheckedContinuation { done in shown.dismiss(animated: false) { done.resume() } }
        try await wait("the reason leaves") { self.window.rootViewController?.presentedViewController == nil }
    }

    func wait(_ what: String, until holds: @MainActor () -> Bool) async throws {
        var deadline = PhoneWaitDeadline(30)
        while !holds() {
            if deadline.expired() { throw PhoneError.refused("Never seen: \(what). Heard: \(window.heard().map(\.label))") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    private func find(_ identifier: String) -> UIButton? {
        var waiting: [UIView] = [window]
        while let view = waiting.popLast() {
            if let button = view as? UIButton, button.accessibilityIdentifier == identifier { return button }
            waiting += view.subviews
        }
        return nil
    }
}

/// The sample computer with the plan in its photo card's place, taking both menus, and the presses it heard.
final class PlanHome: @unchecked Sendable {
    let sample = PhoneSampleHome()
    private let card: [String: Any]
    private let lock = NSLock()
    private var heard: [String] = []

    init(card: [String: Any]) { self.card = card }

    var presses: [String] { lock.withLock { heard } }

    func hear(_ text: String) {
        guard let frame = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              frame["channel"] as? String == PhoneCardRequest.act.rawValue,
              let args = frame["args"] as? [Any], args.count > 1, let action = args[1] as? String else { return }
        lock.withLock { heard.append(action) }
    }

    func said(_ value: Any) -> Any {
        if let list = value as? [Any] { return list.map(said) }
        guard let record = value as? [String: Any] else { return value }
        if record["t"] as? String == "welcome" {
            return record.merging(["changes": [PhoneContract.reviewModelMenu, PhoneContract.buildMenu]]) { $1 }
        }
        if record["id"] as? String == "sample-photo", record["actions"] != nil {
            return record.merging(card.filter { ["title", "body", "actions", "lifecycleId", "offerId"].contains($0.key) }) { $1 }
        }
        return record.mapValues(said)
    }
}

private final class PlanSocket: PhoneSocket, @unchecked Sendable {
    private let inner: PhoneSampleSocket
    private let home: PlanHome

    init(_ home: PlanHome) { self.home = home; inner = home.sample.connect() }

    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if case .string(let text) = message { home.hear(text) }
        try await inner.send(message)
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        guard case .string(let text) = try await inner.receive() else { throw URLError(.cannotParseResponse) }
        let sent = try JSONSerialization.jsonObject(with: Data(text.utf8))
        return .string(String(decoding: try JSONSerialization.data(withJSONObject: home.said(sent)), as: UTF8.self))
    }

    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { inner.sendPing(pongReceiveHandler: pongReceiveHandler) }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { inner.cancel(with: closeCode, reason: reason) }
    var closeCode: URLSessionWebSocketTask.CloseCode { inner.closeCode }
}
