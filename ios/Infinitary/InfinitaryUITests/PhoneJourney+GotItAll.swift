import XCTest

/// The tasks-got-it part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Issue #3258, "Clear many waiting note cards at once on iPhone": one press on Tasks takes Got it on every note about
    /// merged work that needs nothing else, and leaves every other card.
    /// Data: four crewmates' notes about merged work, one of them put aside, beside a merged note with words not sent yet,
    /// one with a line in its thread, a note about work that did not merge, a decision and a saved answer
    /// (tests/helpers/phoneGotItAll.ts).
    /// Completion: with a comment being written on one of the four, the Waiting on you header, below the last card's
    /// notice, counts the other three, and one tap closes those; swiping the notice away opens nothing; the comment is still open on Home; once it is cancelled
    /// the header counts that note too and one tap takes the button away; the computer then holds the other five,
    /// and the press closed no task.
    func testGotItOnEveryNote() async throws {
        try await launchJoined()
        let fixture = try await home("got-it-all-fixture")
        let commented = try XCTUnwrap(fixture["commented"] as? String, "\(fixture)")
        let others = try XCTUnwrap(fixture["others"] as? String, "\(fixture)")
        let last = try XCTUnwrap(fixture["last"] as? String, "\(fixture)")
        let newest = try XCTUnwrap(fixture["newest"] as? String, "\(fixture)")
        let stays = try XCTUnwrap(fixture["stays"] as? [String], "\(fixture)")
        let said = "Which gate does it open?"
        try await openComment(on: commented, saying: said)

        tab("Tasks")
        let button = app.buttons["got-it-all"]
        let notice = app.buttons["phone-notice"]
        XCTAssertTrue(waitForPhonePredicate(NSPredicate { _, _ in notice.exists && notice.label.contains(newest) }, object: nil, timeout: 20) == .completed,
                      "The last card's notice\n\(app.debugDescription)")
        gotItAll(button, reads: others)
        waitForSteadyTarget(button)
        XCTAssertGreaterThanOrEqual(button.frame.minY, notice.frame.maxY, "The button sits below the notice\n\(app.debugDescription)")
        // The frame is as tall for two lines as for one, so the free room beside the words tells whether they had to wrap.
        let words = button.frame
        XCTAssertLessThan(words.minX - app.staticTexts["group-waiting"].frame.maxX, words.width,
                          "The button's words wrap beside room for them\n\(app.debugDescription)")
        try await appearances("tasks-got-it", showing: button)
        tapOnPhone(button)
        XCTAssertTrue(button.waitForAbsence(timeout: 10), "The note being commented on is not the button's\n\(app.debugDescription)")
        picture("tasks-got-it-pressed")
        // The room the notice takes goes with it, which the list must not read as a pull that opens its search.
        waitForSteadyTarget(notice)
        notice.swipeUp()
        XCTAssertTrue(notice.waitForAbsence(timeout: 10), app.debugDescription)
        waitForSteadyTarget(app.scrollViews["tasks-list"])
        XCTAssertFalse(app.textFields["task-search"].exists, "The search stays closed\n\(app.debugDescription)")

        tab("Home")
        let comment = keyboardInput("note-comment")
        XCTAssertTrue(comment.waitForPresence(timeout: 10), "The comment is still open\n\(app.debugDescription)")
        XCTAssertEqual(comment.value as? String, said)
        picture("tasks-got-it-comment-kept")
        tapOnPhone(app.buttons["note-cancel"])
        XCTAssertTrue(comment.waitForAbsence(timeout: 10), app.debugDescription)
        tab("Tasks")
        gotItAll(button, reads: last)
        tapOnPhone(button)
        XCTAssertTrue(button.waitForAbsence(timeout: 10), "Nothing is left for the button to do\n\(app.debugDescription)")
        let after = try await home("got-it-all-wait")
        XCTAssertEqual(after["open"] as? [String], stays)
        XCTAssertEqual(after["closed"] as? [String], [])
    }

    /// The newest card has arrived, so the count holds every card: it is read once, and a wrong one is named at once.
    private func gotItAll(_ button: XCUIElement, reads words: String) {
        XCTAssertTrue(button.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(button.label, words)
    }

    /// Points at the card's one paragraph and writes a comment there, neither queued nor cancelled.
    private func openComment(on title: String, saying said: String) async throws {
        showCard(title)
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        let paragraph = app.webViews.staticTexts["\(title)."].firstMatch
        XCTAssertTrue(paragraph.waitForPresence(timeout: 20), app.debugDescription)
        let point = app.buttons["point-at"]
        XCTAssertTrue(point.waitForPresence(timeout: 10), app.debugDescription)
        reveal(point); tapOnPhone(point)
        reveal(paragraph); tapOnPhone(paragraph)
        let comment = keyboardInput("note-comment")
        focusForPhoneTyping(comment, in: app, overWebContent: true)
        comment.typeText(said)
        XCTAssertEqual(comment.value as? String, said, app.debugDescription)
        try await dismissKeyboardForProbe()
    }
}
