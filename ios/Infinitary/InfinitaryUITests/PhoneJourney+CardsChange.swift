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
        showCard(title)
        waitForShownBodyRevealed()

        // A pick and some words on the card, which reading the change must leave.
        let body = app.webViews.matching(identifier: "card-body").firstMatch
        let pick = body.switches.firstMatch.exists ? body.switches.firstMatch : body.checkBoxes.firstMatch
        XCTAssertTrue(pick.waitForPresence(timeout: 10), app.debugDescription)
        reveal(pick); tapOnPhone(pick)
        let words = "After lunch"
        let note = body.textFields.firstMatch
        reveal(note); focusForPhoneTyping(note, in: app); note.typeText(words)
        try await dismissKeyboardForProbe()

        // 1. The count is a control of a finger's size, and its change opens with every file counted.
        let count = changeCount
        XCTAssertTrue(count.waitForPresence(timeout: 20), "The card's line count must open its change: \(app.debugDescription)")
        reveal(count)
        XCTAssertGreaterThanOrEqual(count.frame.height, 43.5, "The count takes a whole finger")
        picture("change-count")
        let spoken = count.label
        tapOnPhone(count)
        let size = changePart("change-size")
        let first = changePart("change-file-\(try XCTUnwrap(paths["picture"]))")
        XCTAssertTrue(first.waitForPresence(timeout: 20), app.debugDescription)
        let beside = changePart("change-lines").exists
        XCTAssertTrue(size.label.contains(try XCTUnwrap(fixture["count"] as? String)), "The list must say how many files: \(size.label)")
        for what in ["added", "deleted"] {
            let total = try XCTUnwrap(fixture[what] as? Int)
            // The card counts the generated files apart, so all it says adds up to the change.
            let said = spoken.matches(of: try Regex("([0-9,]+) \(what)", as: (Substring, Substring).self))
                .compactMap { Int($0.output.1.replacing(",", with: "")) }.reduce(0, +)
            XCTAssertEqual(said, total, "The card's \(what) lines must add up: \(spoken)")
            let listed = "\(total.formatted(.number.locale(Locale(identifier: "en_US")))) \(what)"
            XCTAssertTrue(size.label.contains(listed), "The files must add up to the card's \(listed): \(size.label)")
        }
        XCTAssertTrue(first.label.contains("art/logo.png"), first.label)
        try await appearances("change-files", showing: first)

        // 2. The code file: each line says what the change did to it, hidden characters show as marks, and text that looks
        // like a page stays text.
        openFile(try XCTUnwrap(paths["code"]))
        let marked = lineSaying(try XCTUnwrap(fixture["marked"] as? String))
        XCTAssertTrue(marked.waitForPresence(timeout: 20), app.debugDescription)
        let pageLike = lineSaying(try XCTUnwrap(fixture["pageLike"] as? String))
        XCTAssertTrue(pageLike.exists, "Text that looks like a page must stay text: \(app.debugDescription)")
        XCTAssertTrue(addedLines.firstMatch.exists, "An added line must say it was added: \(app.debugDescription)")
        XCTAssertFalse(numbersAndSigns.firstMatch.exists, "A line's number and sign are no stops of their own: \(app.debugDescription)")
        XCTAssertEqual("\(marked.value ?? "")", "", "A line with a value too is said twice on an iPad: \(app.debugDescription)")
        XCTAssertEqual(changePart("change-lines").staticTexts.matching(NSPredicate(format: "label CONTAINS 'price.ts'")).firstMatch.exists, beside, "The title names the file where the lines stand alone: \(app.debugDescription)")
        try await appearances("change-lines", showing: marked)

        // 3. The long file goes on a page at a time, and the very long line is cut with what is left of it.
        backToFiles(beside)
        openFile(try XCTUnwrap(paths["long"]))
        let more = changePart("change-lines").buttons["Show more"].firstMatch
        XCTAssertTrue(more.waitForPresence(timeout: 20), app.debugDescription)
        let next = lineSaying(try XCTUnwrap(fixture["nextPage"] as? String))
        XCTAssertFalse(next.exists, "The first page ends before it")
        tapOnPhone(more)
        XCTAssertTrue(next.waitForPresence(timeout: 30), "Show more must go on after the first page")
        backToFiles(beside)
        openFile(try XCTUnwrap(paths["wide"]))
        XCTAssertTrue(lineSaying("wide wide wide").waitForPresence(timeout: 20), app.debugDescription)
        picture("change-wide")

        // 4. The connection drops: the lines say so, and Try again goes on once it is back.
        backToFiles(beside)
        _ = try await home("offline")
        openFile(try XCTUnwrap(paths["renamed"]))
        let again = changePart("change-lines").buttons["Try again"].firstMatch
        XCTAssertTrue(again.waitForPresence(timeout: 30), app.debugDescription)
        picture("change-dropped")
        _ = try await home("online")
        let renamedLine = lineSaying("item.price * item.count")
        for _ in 0..<10 where !renamedLine.exists {
            if again.exists { tapOnPhone(again) }
            if renamedLine.waitForPresence(timeout: 3) { break }
        }
        XCTAssertTrue(renamedLine.exists, "Try again must read the lines once the connection is back: \(app.debugDescription)")
        try await appearances("change-renamed", showing: renamedLine)

        // 5. The card moves on with a file open: its lines stay, and the newer version is offered over them.
        _ = try await home("change-newer")
        let newer = app.buttons["change-read-newer"].firstMatch
        XCTAssertTrue(newer.waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(renamedLine.exists, "The newer version never takes the open one's place: \(app.debugDescription)")
        picture("change-newer")
        tapOnPhone(newer)
        XCTAssertTrue(newer.waitForAbsence(timeout: 20), app.debugDescription)
        openFile(try XCTUnwrap(paths["code"]))
        XCTAssertTrue(lineSaying("total = newest").waitForPresence(timeout: 20), app.debugDescription)

        // 6. Done returns to the card with its pick and its words.
        closeChange()
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        XCTAssertEqual(note.value as? String, words, "Reading the change must keep the words typed on the card")
        XCTAssertEqual("\(pick.value ?? "")", "1", "Reading the change must keep the card's pick")

        // 7. A choice waiting with Undo as a change opens is sent once.
        let away = try await home("change-away")
        let undone = try await home("change-first")
        showCard(try XCTUnwrap(undone["title"] as? String))
        waitForShownBodyRevealed()
        let choice = app.buttons["card-action-go"].firstMatch
        waitUntilEnabled(choice); reveal(choice)
        tapOnPhone(choice)
        XCTAssertTrue(app.buttons["swipe-undo"].firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(count.waitForPresence(timeout: 4), app.debugDescription)
        tapOnPhone(count)
        XCTAssertTrue(app.buttons["close-change"].firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        let sent = try await readPhoneUntil(10, read: { try await home("change-sent", method: "GET")["times"] as? Int ?? 0 }) { $0 > 0 }
        XCTAssertEqual(sent, 1, "The waiting choice must be sent")
        try await staysTrue(4.5, "The waiting choice was sent again") { try await home("change-sent", method: "GET")["times"] as? Int == 1 }
        closeChange()

        // 8. A change no folder on the computer holds names the computer that has it.
        showCard(try XCTUnwrap(away["title"] as? String))
        waitForShownBodyRevealed()
        XCTAssertTrue(count.waitForPresence(timeout: 20), app.debugDescription)
        reveal(count); tapOnPhone(count)
        let standing = app.staticTexts["change-standing"].firstMatch
        XCTAssertTrue(standing.waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(standing.label.contains(try XCTUnwrap(away["computer"] as? String)), standing.label)
        XCTAssertTrue(app.buttons["change-try-again"].firstMatch.exists, app.debugDescription)
        picture("change-away")
        closeChange()
    }

    private var changeCount: XCUIElement { app.webViews["card-facts"].buttons.firstMatch }

    private func changePart(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func lineSaying(_ words: String) -> XCUIElement {
        changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private var numbersAndSigns: XCUIElementQuery {
        changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label IN {'3', '+', '-'}"))
    }

    private var addedLines: XCUIElementQuery {
        changePart("change-lines").descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS ' Added '"))
    }

    private func openFile(_ place: Int) {
        let row = changePart("change-file-\(place)")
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
