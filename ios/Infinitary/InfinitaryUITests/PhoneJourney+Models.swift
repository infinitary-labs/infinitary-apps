import XCTest

/// The settings-models part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-24990's approved plan, "Models and routing": a person on a phone chooses the first mate's model, puts a model in
    /// a level, sets its effort and speed and has it tried first, sets Crew actions and the cost limit, and resets the levels, with no window open.
    /// A change the computer refuses says why under its row and leaves the row as it was; a question answered No sends
    /// nothing; a change whose answer is lost is sent once and the page reads what the computer holds; an older computer
    /// is named as the one to update; and a phone that may only read shows each value with nothing to press.
    /// Data: the settings-pages part's computer (tests/helpers/phoneSettings.ts), its accounts and every model invented or
    /// from the app's own catalog, and the test home's own refusals, lost answer and restarts as another computer.
    /// Completion: the computer holds exactly what the page shows, each change asked for as often as it was pressed.
    /// Resources: this part's own simulator and test home; no account, sign-in, key or signing material.
    func testModelsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let intelligence = app.buttons["phone-settings-intelligence"]
        XCTAssertTrue(intelligence.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(intelligence)
        tapOnPhone(intelligence, repeatDiscarded: false)
        openModels()
        try await appearances("settings-models", showing: modelsTitle)

        pressModelsRow("row-firstmate")
        let model = pressFirstModelsRow(startingWith: "row-firstmate-model=openai-codex/")
        try await settingsHolds("models.firstmate", model)
        let chosen = app.buttons["row-firstmate-model=\(model)"]
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "selected == true"), object: chosen, timeout: 20), .completed, app.debugDescription)
        picture("settings-models-first-mate")
        tapOnPhone(app.buttons["row-page-back"], repeatDiscarded: false)

        let started = try await settingsHeld("models.levels.low")
        pressModelsRow("row-level:low")
        settingsShows(modelsTitle, "Simple")
        pressModelsRow("row-add:low")
        let added = pressFirstModelsRow(startingWith: "row-take:openai-codex/", keeping: "row-take:")
        try await settingsHolds("models.levels.low", (started.split(separator: " ").map(String.init) + [added]).sorted().joined(separator: " "))
        settingsShows(modelsTitle, "Simple")
        picture("settings-models-level")
        pressModelsRow("row-model:\(added)")
        let held = try await settingsHeld("models.levels.low"), refusal = "The test home keeps this model here."
        let inLevel = app.switches["row-use:low"]
        revealModelsRow(inLevel)
        XCTAssertEqual(inLevel.value as? String, "1")
        _ = try await home("refuse-next-change", body: #"{"channel":"inf:models:slots:set","words":"\#(refusal)"}"#)
        toggleOnPhone(inLevel, repeatDiscarded: false)
        settingsShows(modelsProblem, refusal)
        XCTAssertEqual(inLevel.value as? String, "1", "A refused change leaves the row as it was")
        try await settingsHolds("models.levels.low", held)
        picture("settings-models-refused")

        pressModelsRow("row-reasoning:low:\(added)")
        settingsShows(modelsTitle, "Reasoning")
        let effort = pressFirstModelsRow(startingWith: "row-pick=", other: "row-pick=")
        try await settingsHolds("models.efforts.low", "\(added)=\(effort)")
        picture("settings-models-effort")
        tapOnPhone(app.buttons["row-page-back"], repeatDiscarded: false)
        pressModelsRow("row-speed=fast")
        try await settingsHolds("models.fast", added)
        let always = app.switches["row-always"]
        revealModelsRow(always)
        toggleOnPhone(always, repeatDiscarded: false)
        try await settingsHolds("models.first", added)
        picture("settings-models-speed")
        tapOnPhone(app.buttons["row-page-back"], repeatDiscarded: false)
        tapOnPhone(app.buttons["row-page-back"], repeatDiscarded: false)
        settingsShows(modelsTitle, "Models")

        let resets = "asked.inf:models:slots:reset", question = settingsPart("row-question")
        // From a keyboard: the question takes the button's place, so the ring goes to its No, and back to the button after.
        arrowTo(NSPredicate(format: "identifier == 'phone-settings-ring-reset'"), "the reset", within: 30)
        app.typeKey("\n", modifierFlags: [])
        settingsShows(question, "Model pins stay as they are.")
        XCTAssertTrue(settingsPart("phone-settings-ring-ask:reset-no").waitForPresence(timeout: 10), app.debugDescription)
        picture("settings-models-question")
        app.typeKey("\n", modifierFlags: [])
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in !question.exists }, object: nil, timeout: 10), .completed, app.debugDescription)
        XCTAssertTrue(settingsPart("phone-settings-ring-reset").waitForPresence(timeout: 10), app.debugDescription)
        try await settingsHolds("models.levels.low", held)
        let unasked = try await settingsHeld(resets)
        XCTAssertNotEqual(unasked, "1", "No sends nothing")
        pressModelsRow("row-reset")
        pressModelsRow("row-question-yes")
        try await settingsHolds("models.levels.low", started)
        try await settingsHolds(resets, "1")

        pressModelsRow("row-crew-actions=ask")
        try await settingsHolds("models.crewActions", "ask")
        let limit = app.switches["row-cost-limit"]
        revealModelsRow(limit)
        XCTAssertEqual(limit.value as? String, "1", "A new computer stops and asks at its own limit")
        _ = try await home("lose-reply", body: #"{"channel":"inf:settings:cost-limit:set"}"#)
        toggleOnPhone(limit, repeatDiscarded: false)
        settingsShows(modelsProblem, "Could not confirm the change.")
        _ = try await home("online")
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "value == '0'"), object: limit, timeout: 40), .completed,
                       "The page never read what the computer holds\n\(app.debugDescription)")
        try await settingsHolds("asked.inf:settings:cost-limit:set", "1")
        try await settingsHolds("models.costLimit", "none")
        revealModelsRow(limit)
        toggleOnPhone(limit, repeatDiscarded: false)
        try await settingsHolds("models.costLimit", "50")
        revealModelsRow(app.textFields["row-cost-amount"])
        picture("settings-models-lost")
        tapOnPhone(app.buttons["row-page-close"], repeatDiscarded: false)

        _ = try await home("models-older-home")
        openModels()
        let unchecked = settingsPart("row-checks-older")
        revealModelsRow(unchecked)
        settingsShows(unchecked, "Update Infinitary on Test Mac mini before checking for new models here.")
        XCTAssertFalse(app.buttons["row-checks"].exists, app.debugDescription)
        let older = settingsPart("row-crew-older")
        revealModelsRow(older)
        settingsShows(older, "Update Infinitary on Test Mac mini to make changes.")
        XCTAssertFalse(app.buttons["row-crew-actions=full"].exists, app.debugDescription)
        picture("settings-models-older")
        tapOnPhone(app.buttons["row-page-close"], repeatDiscarded: false)

        _ = try await home("read-only")
        openModels()
        let mode = settingsPart("row-crew-actions")
        revealModelsRow(mode)
        XCTAssertFalse(app.buttons["row-crew-actions=full"].exists, "A phone that may only read has nothing to choose\n\(app.debugDescription)")
        XCTAssertFalse(app.buttons["row-reset"].exists, app.debugDescription)
        XCTAssertFalse(app.buttons["row-checks"].exists, app.debugDescription)
        revealModelsRow(settingsPart("row-cost-limit"))
        XCTAssertFalse(app.switches["row-cost-limit"].exists, app.debugDescription)
        picture("settings-models-read-only")
    }

    private var modelsTitle: XCUIElement { app.staticTexts["row-page-title"] }
    private var modelsProblem: XCUIElement { settingsPart("row-page-problem") }

    private func openModels() {
        let models = app.buttons["intelligence-models"]
        settingsScroll(to: models)
        waitForSteadyTarget(models)
        tapOnPhone(models, repeatDiscarded: false)
        settingsShows(modelsTitle, "Models")
        XCTAssertTrue(app.buttons["row-level:low"].waitForPresence(timeout: 20), app.debugDescription)
    }

    /// Brought clear of the sheet's foot. A page opens at its top, so a row is only ever further down.
    private func revealModelsRow(_ row: XCUIElement) {
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        for _ in 0..<12 where !row.isHittable { app.swipeUp(velocity: .slow) }
        waitForSteadyTarget(row)
    }

    private func pressModelsRow(_ id: String) {
        let row = app.buttons[id]
        revealModelsRow(row)
        waitUntilEnabled(row)
        tapOnPhone(row, repeatDiscarded: false)
    }

    /// Presses the first row whose id starts so, other than `other`, and gives the rest of its id: what it stands for.
    private func pressFirstModelsRow(startingWith start: String, keeping lead: String? = nil, other: String = "") -> String {
        let named = NSPredicate(format: "identifier BEGINSWITH %@ AND identifier != %@ AND enabled == true AND selected == false", start, other)
        let row = app.buttons.matching(named).firstMatch
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        let id = row.identifier
        pressModelsRow(id)
        return String(id.dropFirst((lead ?? String(start.prefix { $0 != "=" } + "=")).count))
    }
}
