import XCTest

/// The dictation part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Outside request #3449, from people who answer cards by voice: "Starting to scroll the card closes the keyboard", so
    /// the keyboard's dictation stops. They go on speaking while they read and move around the card, and end with words they
    /// can edit or send.
    /// Data: the disposable home with a long card, a card beside it and a task, and a stand-in for its speech
    /// helper that writes the words this journey sets (tests/helpers/phoneDictation.ts). The simulator has no microphone to
    /// speak into, so the app hears its own steady test tone (PhoneCallSound.swift); this shows what the phone keeps, sends
    /// and draws, never how well speech is understood.
    /// Completion: no microphone shows while the computer cannot write speech; the row stays while the card scrolls and turns
    /// over, past the first piece; the words land in the field and go nowhere by themselves; speech a lost connection cut off
    /// arrives once, and Send waits for it; another card and leaving the app end the listening and keep the words; the reply,
    /// edited and sent, reaches its thread with every spoken word once; a note, the message box, small beside the pager too
    /// where no Call is offered, and a task's box take speech; the microphone goes and comes back with the computer's switch;
    /// a keyboard's keys start, finish and cancel it; and it and a call never show together, by key either.
    func testSpeakAnAnswer() async throws {
        app.launchEnvironment["INFINITARY_TEST_CALL_SPEECH"] = "tone"
        try await launchJoined()
        let cards = try await home("dictation-cards")
        let title = try XCTUnwrap(cards["title"] as? String), other = try XCTUnwrap(cards["other"] as? String)
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 10), app.debugDescription)
        showCard(title)
        waitForShownBodyRevealed()
        let reply = keyboardInput("card-reply"), scroll = app.scrollViews["card-scroll"].firstMatch
        revealForProbe(reply, in: scroll)
        XCTAssertFalse(dictateButton.exists, "A computer that cannot write speech offers no microphone")
        _ = try await home("dictation-ready")
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 10), app.debugDescription)
        try await appearances("dictation-offered", showing: dictateButton)

        // Typed words come first, and the spoken ones go in where the cursor was left.
        focusForPhoneTyping(reply, in: app)
        XCTAssertTrue(dictateButton.waitForAbsence(timeout: 5), "The keyboard has its own microphone")
        reply.typeText("Yes.")
        dragUp(scroll)
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), "Scrolling still closes the keyboard")
        try await speakWhileReading(reply, scroll)
        try await speechOutlivesTheConnection(reply)
        try await endingsKeepTheWords(reply, title: title, other: other)
        try await switchAndKeys(reply)
        try await speakInTheSmallBox()
        try await speakIntoANote(try XCTUnwrap(cards["part"] as? String))
        try await callAndMicrophoneTakeTurns()
        try await editAndSend(reply)
        try await speakOnHome()
        try await speakToATask(try XCTUnwrap(cards["task"] as? String))

        _ = try await home("dictation-off")
        XCTAssertTrue(dictateButton.waitForAbsence(timeout: 10), "Dictation switched off on the computer takes the microphone away")
        let heard = try await home("dictation-state", method: "GET")
        XCTAssertGreaterThan(try XCTUnwrap(heard["warmed"] as? Int), 0, "Opening the microphone got the speech model ready")
    }

    private var dictateButton: XCUIElement { app.buttons["dictate"].firstMatch }
    private var dictationRow: XCUIElement { app.descendants(matching: .any).matching(identifier: "dictation-row").firstMatch }
    private var dictationCheck: XCUIElement { app.buttons["dictation-finish"].firstMatch }

    private func dictateOnPhone() {
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(dictateButton)
        XCTAssertTrue(dictationRow.waitForPresence(timeout: 10), app.debugDescription)
    }
    /// The words the computer writes for what is spoken from here on.
    private func says(_ words: String) async throws { _ = try await home("dictation-says", body: words) }

    private func holds(_ field: XCUIElement, _ words: String, _ why: String, timeout: TimeInterval = 20) {
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in
            (field.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == words
        }, object: nil, timeout: timeout), .completed, "\(why): \(String(describing: field.value))")
    }
    private func speaksForASecond() async throws {
        try await staysTrue(1, "The phone stopped listening by itself") { dictationRow.exists }
    }
    private func stillListens(_ why: String) {
        XCTAssertTrue(dictationCheck.isHittable, "\(why) leaves the check in reach\n\(app.debugDescription)")
    }
    /// The moving waveform keeps the card's pixels changing while the phone listens, so a scroll's end is read from where
    /// the card's body stands.
    private func scrollEnds() {
        let body = app.webViews.matching(identifier: "card-body").firstMatch
        var last: CGRect?
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in
            let now = body.frame
            defer { last = now }
            return last == now
        }, object: nil, timeout: 10), .completed, "The card never stopped scrolling: \(String(describing: last))")
    }
    private func dragUp(_ scroll: XCUIElement) {
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
            .press(forDuration: 0.05, thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)),
                   withVelocity: XCUIGestureVelocity(rawValue: 150), thenHoldForDuration: 0.3)
    }

    /// The report itself: reading and moving around the card while speaking, for longer than one piece of sound.
    private func speakWhileReading(_ reply: XCUIElement, _ scroll: XCUIElement) async throws {
        revealForProbe(reply, in: scroll)
        try await says("Take the evening tide,")
        dictateOnPhone()
        XCTAssertFalse(app.buttons["call-start"].exists, "Call goes while the phone listens")
        try await appearances("dictation-listening", showing: dictationCheck)
        for _ in 0..<2 { scroll.swipeDown(); scrollEnds() }
        stillListens("Scrolling to the card's top")
        picture("dictation-scrolled-to-the-top")
        scroll.swipeUp(); scrollEnds()
        stillListens("Scrolling back")
        let cue = app.buttons["thread-cue"]
        reveal(cue); tapOnPhone(cue)
        XCTAssertTrue(app.staticTexts["thread-title"].waitForPresence(timeout: 10), app.debugDescription)
        stillListens("The card's other side")
        picture("dictation-card-turned-over")
        let back = app.buttons["thread-return"]
        tapOnPhone(back)
        XCTAssertTrue(app.staticTexts["thread-title"].waitForAbsence(timeout: 10), app.debugDescription)
        // A piece with no pause ends after 30 seconds, and the phone goes on listening.
        let first = try await readPhoneUntil(40, interval: 1, read: { try await self.home("dictation-state", method: "GET")["pieces"] as? Int }, until: { $0 == 1 })
        XCTAssertEqual(first, 1, "The first piece went while the phone listens")
        stillListens("The first piece's words")
        try await says("and book the crane.")
        tapOnPhone(dictationCheck)
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 10), app.debugDescription)
        revealForProbe(reply, in: scroll)
        holds(reply, "Yes. Take the evening tide, and book the crane.", "Both pieces land once, in order")
        XCTAssertTrue(dictateButton.isHittable && app.buttons["send-reply"].isEnabled, "The microphone stands before Send, and nothing was sent")
        try await appearances("dictation-words-to-send", showing: app.buttons["send-reply"])
    }

    /// "The phone keeps each piece of sound until the computer's words for it arrive, and Send waits for them."
    private func speechOutlivesTheConnection(_ reply: XCUIElement) async throws {
        try await says("Tell the pilot.")
        _ = try await home("dictation-hold")
        dictateOnPhone()
        tapOnPhone(dictationCheck)
        let line = app.staticTexts["dictation-progress"]
        XCTAssertTrue(line.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.buttons["send-reply"].isEnabled, "Send waits for the spoken words")
        picture("dictation-send-waits")
        _ = try await readPhoneUntil(20, interval: 1, read: { try await self.home("dictation-state", method: "GET")["held"] as? Int }, until: { $0 == 1 })
        _ = try await home("offline")
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label CONTAINS 'Test Mac mini'"), object: line, timeout: 35), .completed, app.debugDescription)
        picture("dictation-out-of-reach")
        // The computer wrote the words with nobody to answer.
        _ = try await home("dictation-answer")
        _ = try await home("online")
        holds(reply, "Yes. Take the evening tide, and book the crane. Tell the pilot.", "The piece goes again and lands once", timeout: 40)
        XCTAssertTrue(line.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.buttons["send-reply"].isEnabled, "Send is back once every word is in")
    }

    private func endingsKeepTheWords(_ reply: XCUIElement, title: String, other: String) async throws {
        let scroll = app.scrollViews["card-scroll"].firstMatch
        try await says("Before noon.")
        dictateOnPhone()
        // The pager's own button: the menu's glass shows the moving waveform under its rows, which never hold still.
        chromeBackOnPhone(in: app)
        tapOnPhone(app.buttons["next-card"])
        XCTAssertTrue(cardHeading(other).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 10), "Another card ends the listening")
        showCard(title)
        revealForProbe(reply, in: scroll)
        holds(reply, "Yes. Take the evening tide, and book the crane. Tell the pilot. Before noon.", "The words stay with the card they were spoken on")
        try await says("Mind the wind.")
        dictateOnPhone()
        try await speaksForASecond()
        XCUIDevice.shared.press(.home)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in self.app.state != .runningForeground }, object: nil, timeout: 10), .completed, "Home leaves the app")
        app.activate()
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 20), "Leaving the app ends the listening")
        revealForProbe(reply, in: scroll)
        holds(reply, "Yes. Take the evening tide, and book the crane. Tell the pilot. Before noon. Mind the wind.", "Leaving the app keeps what was heard", timeout: 40)
    }

    /// The computer's Dictation switch, with the card up, and a keyboard's keys (docs/keyboard.md).
    private func switchAndKeys(_ reply: XCUIElement) async throws {
        let written = "Yes. Take the evening tide, and book the crane. Tell the pilot. Before noon. Mind the wind."
        _ = try await home("dictation-off")
        XCTAssertTrue(dictateButton.waitForAbsence(timeout: 10), "Dictation switched off on the computer takes the microphone away")
        _ = try await home("dictation-on")
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 10), "Dictation switched on again brings it back\n\(app.debugDescription)")
        try await says("Leave this out.")
        app.typeKey("d", modifierFlags: [.command, .option])
        XCTAssertTrue(dictationRow.waitForPresence(timeout: 10), "The keys start the listening\n\(app.debugDescription)")
        app.typeKey("c", modifierFlags: [.command, .option])
        XCTAssertFalse(app.staticTexts["call-time"].waitForExistence(timeout: 1.5), "The call's keys do nothing while the phone listens")
        stillListens("The call's keys")
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 10), "Escape cancels the listening")
        holds(reply, written, "Escape drops what had no words yet")
        try await says("The tug can wait.")
        app.typeKey("d", modifierFlags: [.command, .option])
        XCTAssertTrue(dictationRow.waitForPresence(timeout: 10), app.debugDescription)
        try await speaksForASecond()
        app.typeKey("d", modifierFlags: [.command, .option])
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 10), "The keys finish the listening")
        holds(reply, written + " The tug can wait.", "The keys keep what was said")
    }

    /// The box beside the card's pager has room for one button: this microphone where no Call is offered,
    /// as by a computer from before calls.
    private func speakInTheSmallBox() async throws {
        _ = try await home("carried-older-home")
        chromeBackOnPhone(in: app)
        XCTAssertTrue(app.buttons["call-start"].waitForAbsence(timeout: 30), app.debugDescription)
        let inBox = app.otherElements["phone-composer"].buttons["dictate"].firstMatch
        XCTAssertTrue(inBox.waitForPresence(timeout: 30), app.debugDescription)
        picture("dictation-small-box")
        let small = app.otherElements["phone-composer"].firstMatch.frame.width
        tapOnPhone(inBox)
        XCTAssertTrue(dictationRow.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertGreaterThan(dictationRow.frame.width, small, "Listening opens the box to the whole row")
        picture("dictation-small-box-listening")
        tapOnPhone(app.buttons["dictation-cancel"].firstMatch)
        XCTAssertTrue(dictationRow.waitForAbsence(timeout: 10), app.debugDescription)
        _ = try await home("offline")
        _ = try await home("online")
        XCTAssertTrue(app.buttons["call-start"].waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertFalse(inBox.exists, "The small box holds Call alone")
    }

    /// "End with words they can edit or send": the reply's own thread holds every word once, and only after Send.
    private func editAndSend(_ reply: XCUIElement) async throws {
        func said() async throws -> String { (try await home("dictation-thread", method: "GET")["said"] as? [String] ?? []).joined(separator: "\n") }
        let before = try await said()
        XCTAssertFalse(before.contains("evening tide"), "The spoken words went without Send")
        revealForProbe(reply, in: app.scrollViews["card-scroll"].firstMatch)
        focusForPhoneTyping(reply, in: app)
        reply.typeText("By eleven.")
        tapOnPhone(app.buttons["send-reply"])
        let thread = try await readPhoneUntil(30, interval: 1, read: said, until: { $0.contains("By eleven.") })
        for words in ["Yes.", "Take the evening tide,", "and book the crane.", "Tell the pilot.", "Before noon.", "Mind the wind.", "The tug can wait.", "By eleven.", "Which hour exactly?"] {
            XCTAssertEqual(thread.components(separatedBy: words).count, 2, "The thread holds \"\(words)\" once: \(thread)")
        }
        picture("dictation-sent")
    }

    private func speakIntoANote(_ part: String) async throws {
        let point = app.buttons["point-at"]
        reveal(point); tapOnPhone(point)
        let paragraph = app.webViews.staticTexts[part].firstMatch
        reveal(paragraph); tapOnPhone(paragraph)
        let editor = app.descendants(matching: .any).matching(identifier: "note-editor").firstMatch
        XCTAssertTrue(editor.waitForPresence(timeout: 10), app.debugDescription)
        // The editor opens with the keyboard up, whose own microphone is there; reading on closes it.
        let inNote = editor.buttons["dictate"].firstMatch, scroll = app.scrollViews["card-scroll"].firstMatch
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), "The note opens with the keyboard")
        waitForSteadyTarget(editor)
        XCTAssertFalse(inNote.exists, "The keyboard has its own microphone")
        dragUp(scroll)
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), "Scrolling closes the note's keyboard")
        XCTAssertTrue(inNote.waitForPresence(timeout: 10), app.debugDescription)
        reveal(inNote)
        picture("dictation-note-offered")
        try await says("Which hour exactly?")
        tapOnPhone(inNote)
        XCTAssertTrue(dictationRow.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertGreaterThan(dictationRow.frame.minX, editor.frame.minX + 4, "The row stands in the note's field, not over its frame")
        picture("dictation-note-listening")
        tapOnPhone(dictationCheck)
        holds(keyboardInput("note-comment"), "Which hour exactly?", "The note takes the words")
        tapOnPhone(app.buttons["note-queue"])
        XCTAssertTrue(editor.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["queued-notes-count"].waitForPresence(timeout: 10), app.debugDescription)
    }

    /// "It and a call never listen together: a call on this phone hides it."
    private func callAndMicrophoneTakeTurns() async throws {
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 10), app.debugDescription)
        chromeBackOnPhone(in: app)
        tapOnPhone(app.buttons["call-start"])
        XCTAssertTrue(app.staticTexts["call-time"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(dictateButton.exists, "A call on this phone hides the microphone")
        picture("dictation-gone-during-a-call")
        tapOnPhone(app.buttons["call-end"])
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 15), app.debugDescription)
    }

    /// The message box with no card up, whose listening row also sends.
    private func speakOnHome() async throws {
        // The home tells of the last turn together with this task.
        _ = try await home("talk-fixture")
        _ = try await home("empty-cards")
        XCTAssertTrue(dictateButton.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(app.buttons["call-start"].exists, "The microphone stands beside Call")
        try await appearances("dictation-home", showing: dictateButton)
        try await says("What waits on me today?")
        dictateOnPhone()
        try await appearances("dictation-home-listening", showing: dictationCheck)
        tapOnPhone(app.buttons["dictation-send"])
        let sent = try await readPhoneUntil(30, interval: 1, read: { (try await self.home("talk-state", method: "GET")["lastTurn"] as? [String: Any])?["you"] as? String },
                                            until: { $0 == "What waits on me today?" })
        XCTAssertEqual(sent, "What waits on me today?", "Send in the listening row sends the words once they are in")
    }

    private func speakToATask(_ task: String) async throws {
        tab("Tasks")
        let row = app.buttons["task-\(task)"]
        XCTAssertTrue(row.waitForPresence(timeout: 10), app.debugDescription); tapOnPhone(row)
        let crewmate = app.buttons["record-tab-crewmate"]
        XCTAssertTrue(crewmate.waitForPresence(timeout: 10), app.debugDescription); tapOnPhone(crewmate)
        try await says("Check the chart first.")
        dictateOnPhone()
        picture("dictation-task-listening")
        tapOnPhone(dictationCheck)
        holds(keyboardInput("steer-box"), "Check the chart first.", "The task's box takes the words")
        try await appearances("dictation-task", showing: dictateButton)
    }
}
