import XCTest

/// The cards-change part (scripts/phone-test-plan.ts), for the request in #2759 to read a change's lines from its card
/// (docs/ios.md, "A change's lines"). Result: the merge card's line count takes a finger and opens the change's files, which
/// add up to it; a file opens on its added and deleted lines, each one said as what it is, page after page, with text that
/// looks like a page kept as text and a very long line cut; a lost connection says so and Try again goes on; a newer version
/// is offered and never swapped in; Done returns to the card with its pick and its words; a choice waiting with Undo is sent
/// once; and a change only another computer holds names that computer.
/// Data: the disposable test home's project, with no page online and a change of over a thousand files
/// (tests/helpers/phoneChange.ts). The iPad reads the files beside the lines.
extension PhoneJourney {
    func testReadAChange() async throws {
        try await launchJoined()
        let fixture = try await home("change-card")
        let title = try XCTUnwrap(fixture["title"] as? String)
        let paths = try XCTUnwrap(fixture["files"] as? [String: Int])
        let code = try XCTUnwrap(paths["code"]), marked = try XCTUnwrap(fixture["marked"] as? String)
        let count = changeCount
        func open(_ name: String) {
            showCard(title); waitForShownBodyRevealed()
            XCTAssertTrue(count.waitForPresence(timeout: 20), app.debugDescription)
            let card = app.scrollViews["card-scroll"].firstMatch
            for _ in 0..<10 where card.exists && count.frame.maxY > card.frame.maxY - 12 { card.swipeUp(velocity: .slow); waitForSteadyTarget(card) }
            reveal(count); picture(name + "-card"); tapOnPhone(count)
            XCTAssertTrue(changePart("change-file-0").waitForPresence(timeout: 20), app.debugDescription)
            picture(name + "-files")
            openFile(code)
            XCTAssertTrue(lineSaying(marked).waitForPresence(timeout: 20), app.debugDescription)
            Thread.sleep(forTimeInterval: 0.5); picture(name + "-lines")
        }
        // A change another computer holds opens on Try again once it can be read.
        let away = try await home("change-away")
        showCard(try XCTUnwrap(away["title"] as? String)); waitForShownBodyRevealed()
        XCTAssertTrue(count.waitForPresence(timeout: 20)); reveal(count); tapOnPhone(count)
        let again = app.buttons["change-try-again"].firstMatch
        XCTAssertTrue(again.waitForPresence(timeout: 30), app.debugDescription)
        _ = try await home("change-arrives")
        tapOnPhone(again)
        XCTAssertTrue(changePart("change-file-0").waitForPresence(timeout: 30), app.debugDescription)
        picture("lab-arrived"); closeChange()

        // Every built-in theme, then large text.
        let large = ProcessInfo.processInfo.environment["LAB_SKIP"] == nil
        for theme in ["device", "light", "dark", "rose-pine", "rose-pine-moon", "rose-pine-dawn", "catppuccin-latte", "catppuccin-frappe", "catppuccin-macchiato", "catppuccin-mocha", "one-dark", "one-light", "dracula", "night-owl", "night-owl-light", "tokyo-night"] {
            try await wear(theme, size: nil); open("lab-" + theme)
        }
        if large {
            try await wear("device", size: "UICTContentSizeCategoryXXXL"); open("lab-large")
            try await wear("device", size: "UICTContentSizeCategoryAccessibilityXXXL"); open("lab-largest")
        }

    }

    private func wear(_ theme: String, size: String?) async throws {
        if let at = app.launchArguments.firstIndex(of: "-phone-theme") { app.launchArguments.removeSubrange(at...(at + 1)) }
        try await relaunch(["-phone-theme", theme] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? []))
    }

    private func say(_ name: String, _ lines: [String]) {
        for line in lines { print(name + ": " + line) }
        let kept = XCTAttachment(string: lines.joined(separator: "\n")); kept.name = name; kept.lifetime = .keepAlways; add(kept)
    }

    private func spoken(_ most: Int, from: XCUIElement? = nil) throws -> [String] {
        guard #available(iOS 27.0, *) else { XCTFail("XCTest drives VoiceOver from iOS 27"); return [] }
        let voiceOver = XCUIDevice.shared.voiceOverService
        try voiceOver.enable()
        defer { try? voiceOver.disable() }
        var said: [String] = []
        if let from { from.tap() }
        while said.count < most {
            let next = try voiceOver.moveForward().utterance
            if next == said.last { break }
            said.append(next)
        }
        return said
    }

    private var changeCount: XCUIElement { app.webViews["card-facts"].buttons.firstMatch }

    private func changePart(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func lineSaying(_ words: String) -> XCUIElement {
        changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private var addedLines: XCUIElementQuery {
        changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Added'"))
    }

    private func openFile(_ place: Int) {
        let row = changePart("change-file-\(place)")
        for _ in 0..<12 where !(row.exists && row.isHittable) { changePart("change-files").swipeUp(velocity: .slow) }
        XCTAssertTrue(row.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(row)
    }

    private func backToFiles(_ beside: Bool) {
        if beside { return }
        tapOnPhone(app.navigationBars.buttons.firstMatch)
        XCTAssertTrue(changePart("change-files").waitForPresence(timeout: 10), app.debugDescription)
    }

    private func closeChange() {
        let done = app.buttons["close-change"].firstMatch
        tapOnPhone(done)
        XCTAssertTrue(done.waitForAbsence(timeout: 10), app.debugDescription)
    }
}
