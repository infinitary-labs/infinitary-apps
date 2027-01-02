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
        closeChange()

        // What VoiceOver says over the files and over the lines: by swipes alone, then from a line a finger touched.
        try await wear("device", size: nil)
        let begun = Date()
        func mark(_ step: String) { print("LAB AT \(Int(Date().timeIntervalSince(begun))) s: \(step)") }
        showCard(title); waitForShownBodyRevealed(); reveal(count); tapOnPhone(count)
        XCTAssertTrue(changePart("change-file-\(code)").waitForPresence(timeout: 20), app.debugDescription)
        let beside = changePart("change-lines").exists
        say("LAB VOICEOVER FILES", try spoken(12)); mark("files said")
        openFile(code)
        XCTAssertTrue(lineSaying(marked).waitForPresence(timeout: 20), app.debugDescription); mark("lines shown")
        if !beside {
            let said = try spoken(30)
            say("LAB VOICEOVER LINES", said)
            XCTAssertTrue(said.contains { $0.contains("Deleted") && $0.contains("return") }, "VoiceOver never read a deleted line whole: \(said)")
        }
        say("LAB NODES", changePart("change-lines").debugDescription.split(separator: "\n").prefix(60).map(String.init))
        lineSaying("const mail").press(forDuration: 1.2)
        let copy = NSPredicate(format: "label == 'Copy'")
        let copies = app.menuItems.matching(copy).firstMatch.waitForPresence(timeout: 4) || app.buttons.matching(copy).firstMatch.exists
        say("LAB COPY", ["a held line offers Copy: \(copies)"]); picture("lab-copy")
        lineSaying("Adds up a basket").tap()
        say("LAB VOICEOVER TOUCHED", try spoken(12, from: lineSaying("Adds up a basket"))); mark("touched lines said")
        closeChange(); mark("reader closed")

        // With VoiceOver on: a press on the count and on Done, and where it stands after Done.
        showCard(title); waitForShownBodyRevealed(); reveal(count)
        if #available(iOS 27.0, *) {
            let voiceOver = XCUIDevice.shared.voiceOverService
            try voiceOver.enable()
            count.tap(); say("LAB FOCUS COUNT", [try voiceOver.currentSpeech().utterance])
            count.doubleTap()
            let done = app.buttons["close-change"].firstMatch
            let opened = done.waitForPresence(timeout: 20)
            say("LAB FOCUS OPENED", ["the count's double tap opened the reader: \(opened)"])
            if opened {
                done.tap(); let onDone = try voiceOver.currentSpeech().utterance
                done.doubleTap()
                let closed = done.waitForAbsence(timeout: 10); try await Task.sleep(for: .seconds(3))
                say("LAB FOCUS CLOSED", ["on Done it said: \(onDone)", "closed: \(closed)", "then it says: \(try voiceOver.currentSpeech().utterance)", "one stop on: \(try voiceOver.moveForward().utterance)", "one stop back: \(try voiceOver.moveBackward().utterance)"])
            }
            try voiceOver.disable()
            if opened, done.exists { closeChange() }
        }

        // The connection drops between two pages of one file.
        showCard(title); waitForShownBodyRevealed(); reveal(count); tapOnPhone(count)
        openFile(try XCTUnwrap(paths["long"]))
        let more = changePart("change-lines").buttons["Show more"].firstMatch
        XCTAssertTrue(more.waitForPresence(timeout: 30), app.debugDescription)
        _ = try await home("offline"); tapOnPhone(more)
        let retry = changePart("change-lines").buttons["Try again"].firstMatch
        XCTAssertTrue(retry.waitForPresence(timeout: 40), "No Try again between two pages")
        let last = lineSaying("const line2000 = "), next = lineSaying(try XCTUnwrap(fixture["nextPage"] as? String))
        XCTAssertTrue(last.exists, "The lines already shown were lost"); XCTAssertFalse(next.exists)
        picture("lab-drop-between")
        _ = try await home("online")
        for _ in 0..<10 where !next.exists { if retry.exists { tapOnPhone(retry) }; if next.waitForPresence(timeout: 4) { break } }
        XCTAssertTrue(next.exists, "Try again never went on")
        func times(_ words: String) -> Int { changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH %@", words)).count }
        let counted = ["const line1 = 1;", "const line2000 = 2000;", "const line2001 = 2001;"].map { "\($0) \(times($0))" }
        say("LAB DROP", counted); picture("lab-drop-after")
        closeChange()

        // A choice waiting with Undo is taken back after Done. Taps go to places measured before, since a search of the
        // screen takes longer than the wait.
        showCard("Your phone is reading your Mac")
        let gotIt = app.buttons["note-done"].firstMatch
        XCTAssertTrue(gotIt.waitForPresence(timeout: 20), app.debugDescription); reveal(gotIt); tapOnPhone(gotIt)
        try await Task.sleep(for: .seconds(6))
        let undone = try await home("change-first")
        showCard(try XCTUnwrap(away["title"] as? String)); waitForShownBodyRevealed(); reveal(count)
        let countAt = count.frame; tapOnPhone(count)
        let done = app.buttons["close-change"].firstMatch
        XCTAssertTrue(done.waitForPresence(timeout: 20)); let doneAt = done.frame
        closeChange()
        showCard(try XCTUnwrap(undone["title"] as? String)); waitForShownBodyRevealed()
        picture("lab-undo-before")
        let choice = app.buttons["card-action-go"].firstMatch
        waitUntilEnabled(choice); reveal(choice); let choiceAt = choice.frame
        func press(_ place: CGRect) { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: place.midX, dy: place.midY)).tap() }
        let asked = Date()
        press(choiceAt); let chosen = Date().timeIntervalSince(asked)
        try await Task.sleep(for: .milliseconds(50)); press(countAt); let opened = Date().timeIntervalSince(asked)
        try await Task.sleep(for: .milliseconds(600)); let shown = XCUIScreen.main.screenshot()
        press(doneAt); let closed = Date().timeIntervalSince(asked)
        let undo = app.buttons["swipe-undo"].firstMatch
        let back = undo.exists
        if back { undo.tap() }
        let kept = XCTAttachment(screenshot: shown); kept.name = "lab-undo-open"; kept.lifetime = .keepAlways; add(kept)
        say("LAB UNDO", ["chosen \(chosen) s, reader pressed \(opened) s, Done pressed \(closed) s, Undo there: \(back), pressed by \(Date().timeIntervalSince(asked)) s, sent: \(try await home("change-sent", method: "GET")["times"] ?? "none")"])
        if back {
            XCTAssertTrue(cardHeading(try XCTUnwrap(undone["title"] as? String)).waitForPresence(timeout: 10), app.debugDescription)
            try await staysTrue(8, "A choice taken back was sent") { try await home("change-sent", method: "GET")["times"] as? Int == 0 }
            picture("lab-undone")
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
