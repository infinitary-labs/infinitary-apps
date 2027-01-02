import XCTest

/// The integrations and integrations-manage parts (scripts/phone-test-plan.ts): their tests and the steps only they take.
extension PhoneJourney {
    /// INF-24987: with no computer window open, a person connects Notion and a server of their own in the phone's browser.
    /// Data: a test home whose secret store has no keyring yet, and stand-in services (tests/helpers/phoneIntegrations.ts);
    /// nobody signs in to anything real. The simulator shares the test home's loopback address, where the sign-in itself
    /// listens, so the phone asks for the address the browser ended on; the caught way is the Android journey's and
    /// PhoneSignInReturnTests'.
    /// Completion: the page holds every sign-in while the computer still reads whether it can keep one, then says it
    /// cannot before one starts, and nothing is asked of it; a keyring set up where the page says readies every sign-in with
    /// Settings left open; a question backed out of asks nothing; another sign-in's
    /// return is refused and the sign-in still waits; a cancelled sign-in takes nothing, its own return included, and
    /// neither does one the computer ended, which says why; a return that reaches the computer while the phone is away
    /// still connects, and the phone says so once it is back.
    func testIntegrationsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        try await nowhereToKeep()
        try await setsUpKeyring()
        try await connectsNotion()
        let joined = try await connectionsState()
        let own = try XCTUnwrap(joined["own"] as? String)
        try await cancelsASignIn(own)
        try await endsThere(own)
        try await answersLate()
        let end = try await connectionsState()
        XCTAssertEqual(connectedNames(end), ["Notion", "Notes"])
        XCTAssertEqual(end["asked"] as? [String], Array(repeating: "inf:integrations:add", count: 4), "Each sign-in had its own yes")
    }

    /// INF-24987: the same person connects Slack and X through apps of their own and Discord with its bot's token, then
    /// reads what each may do, signs in again and disconnects. Data: the same test home, whose stand-ins take one app, and
    /// one token, each.
    /// Completion: each app step shows the value to copy; the typed secrets are nowhere on the phone; a token whose
    /// owner said no is never sent; a refused token says so; what Discord may do without asking follows the computer and
    /// is never asked to change; a lapsed Slack signs in again; X is gone once disconnected; a computer without this change
    /// is named as the one to update.
    func testManageIntegrationsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        openConnections()
        try await keepsDiscordsTokenAfterANo()
        _ = try await home("biometry-enroll")
        _ = try await home("integrations-own-app-port")
        try await slackAndX()
        try await connectsDiscord()
        try await rulesShown()
        try await signsInAgain()
        try await disconnectsOne()
        let asked = try await connectionsState()["asked"] as? [String]
        XCTAssertEqual(asked, ["add", "add", "discord", "discord", "sign-in-again", "remove"].map { "inf:integrations:\($0)" },
                       "Every change had its own yes, and no rule was asked to change")
        closeConnections()

        _ = try await home("integrations-older-home")
        openConnections()
        XCTAssertTrue(app.buttons["connection-add-notion"].waitForAbsence(timeout: 40), "An older computer takes no sign-in from here")
        bringConnection(settingsPart("connections-unable"))
        settingsShows(settingsPart("connections-unable"), "Update Infinitary on Test Mac mini to make changes.")
        picture("integrations-older-computer")
    }

    private func nowhereToKeep() async throws {
        _ = try await home("integrations-no-keyring")
        _ = try await home("integrations-store-slow")
        openConnections()
        let blocked = settingsPart("connections-blocked")
        let checking = "Checking whether Test Mac mini can keep a sign-in…"
        XCTAssertTrue(blocked.waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(blocked, checking)
        settingsShows(settingsPart("google-not-yet"), checking)
        XCTAssertFalse(app.buttons["google-set-up"].isEnabled, "Google waits for the computer's answer")
        for what in ["notion", "mcp"] {
            let add = app.buttons["connection-add-\(what)"]
            XCTAssertTrue(add.waitForPresence(timeout: 20), app.debugDescription)
            XCTAssertFalse(add.isEnabled, "\(what) waits for the computer's answer")
        }
        picture("integrations-store-checking")
        _ = try await home("integrations-store-answers")
        settingsShows(blocked, "The secret store on Test Mac mini has no keyring yet, so it cannot keep a sign-in. Set one up in Settings → Secrets approvals.")
        settingsShows(settingsPart("google-not-yet"), "Test Mac mini cannot keep a sign-in yet")
        XCTAssertFalse(app.buttons["google-set-up"].isEnabled, "Google is not offered yet")
        let notion = app.buttons["connection-add-notion"]
        XCTAssertFalse(notion.isEnabled, "Notion is not offered yet")
        XCTAssertTrue(notion.label.contains("Test Mac mini cannot keep a sign-in yet"), notion.label)
        picture("integrations-no-keyring")
        let asked = try await connectionsState()["asked"] as? [String]
        XCTAssertEqual(asked, [])
    }

    /// Where the page sends the person: Secrets approvals, then back, with Settings open all along. Face ID is off again
    /// after it, so the next question has the passcode sheet's Cancel.
    private func setsUpKeyring() async throws {
        _ = try await home("biometry-enroll")
        let back = app.buttons["phone-settings-back"]
        tapOnPhone(back, repeatDiscarded: false)
        showThisPhoneSide()
        tapOnPhone(app.buttons["phone-settings-approvals"], repeatDiscarded: false)
        let password = app.secureTextFields["keyring-password"]
        XCTAssertTrue(password.waitForPresence(timeout: 20), app.debugDescription)
        waitUntilHittable(password)
        tapOnPhone(password)
        password.typeText("invented-phone-keyring\n")
        app.secureTextFields["keyring-again"].typeText("invented-phone-keyring\n")
        // The system's own question the first time Face ID is used here.
        let permitted = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["OK"]
        if permitted.waitForPresence(timeout: 5) { tapOnPhone(permitted, repeatDiscarded: false) }
        _ = try await home("face-in-view")
        XCTAssertTrue(password.waitForAbsence(timeout: 20), app.debugDescription)
        _ = try await home("face-away")
        _ = try await home("biometry-unenroll")

        tapOnPhone(back, repeatDiscarded: false)
        XCTAssertTrue(phoneSettingsSides.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(phoneSettingsSides.buttons.matching(NSPredicate(format: "selected == false")).firstMatch)
        let row = app.buttons["phone-settings-integrations"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(settingsPart("connections-blocked").waitForAbsence(timeout: 20), app.debugDescription)
        XCTAssertTrue(settingsPart("google-not-yet").waitForAbsence(timeout: 10), app.debugDescription)
        let notion = app.buttons["connection-add-notion"]
        XCTAssertTrue(notion.waitForPresence(timeout: 20), app.debugDescription)
        waitUntilEnabled(notion)
        picture("integrations-keyring-set-up")
    }

    private func connectsNotion() async throws {
        addConnection("notion")
        settingsShows(signInPart("sign-in-title"), "Add Notion")
        try await appearances("integrations-notion", showing: signInPart("sign-in-title"))
        try await sendsWithANo()
        _ = try await home("biometry-enroll")

        try await signsInThrough()
        signInSays("waiting", "Finish signing in to Notion in your browser.")
        signInSays("foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        picture("integrations-waiting")
        let (address, other) = try await approveConnection()
        enterConnectionField("address", other)
        pressStep("send")
        signInSays("problem", "That address is not this sign-in's.")
        signInSays("waiting", "Finish signing in to Notion in your browser.")
        picture("integrations-refused")
        let waiting = try await connectionsState()
        XCTAssertEqual(connectedNames(waiting), [])
        enterConnectionField("address", address, over: true)
        pressStep("send")
        settingsShows(signInPart("sign-in-title"), "Notion is connected on Test Mac mini.")
        picture("integrations-connected")
        pressStep("done")
        XCTAssertTrue(app.buttons["connection-Notion"].waitForPresence(timeout: 20), app.debugDescription)
    }

    private func cancelsASignIn(_ own: String) async throws {
        addConnection("mcp")
        enterConnectionField("name", "Notes")
        enterConnectionField("runs", own)
        try await signsInThrough()
        _ = try await approveConnection()
        pressStep("cancel")
        let runs = app.textFields["sign-in-field-runs"]
        XCTAssertTrue(runs.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(runs.value as? String, own, "The form keeps what was typed")
        let left = try await readPhoneUntil(20, read: { try await connectionsState() }, until: { $0["waiting"] is NSNull })
        XCTAssertTrue(left["waiting"] is NSNull, "The computer still waits for a cancelled sign-in")
        let late = try await home("integrations-bring-back")
        XCTAssertNotEqual(late["status"] as? Int, 200, "The computer takes no return of a cancelled sign-in")
        let after = try await connectionsState()
        XCTAssertEqual(connectedNames(after), ["Notion"])
    }

    /// A window on the computer ends the sign-in while its page is still open in the phone's browser.
    private func endsThere(_ own: String) async throws {
        try await signsInThrough()
        _ = try await approveConnection()
        _ = try await home("integrations-stop")
        signInSays("problem", "The sign-in was cancelled.")
        XCTAssertFalse(app.textFields["sign-in-field-address"].exists, "An ended sign-in asks for no address")
        picture("integrations-ended")
        let late = try await home("integrations-bring-back")
        XCTAssertNotEqual(late["status"] as? Int, 200, "The computer takes no return of a sign-in that ended")
        let after = try await connectionsState()
        XCTAssertEqual(connectedNames(after), ["Notion"])
        pressStep("retry")
        let runs = app.textFields["sign-in-field-runs"]
        XCTAssertTrue(runs.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(runs.value as? String, own, "Trying again starts from what was typed")
    }

    private func answersLate() async throws {
        try await signsInThrough()
        _ = try await approveConnection()
        _ = try await home("offline")
        XCTAssertTrue(app.textFields["sign-in-field-address"].waitForAbsence(timeout: 40), app.debugDescription)
        settingsShows(signInPart("sign-in-line-0"), "Test Mac mini is out of reach.")
        picture("integrations-out-of-reach")
        let back = try await home("integrations-bring-back")
        XCTAssertEqual(back["status"] as? Int, 200)
        _ = try await home("online")
        settingsShows(signInPart("sign-in-title"), "Notes is connected on Test Mac mini.")
        pressStep("done")
        XCTAssertTrue(app.buttons["connection-Notes"].waitForPresence(timeout: 20), app.debugDescription)
    }

    private func slackAndX() async throws {
        let values = try await connectionsState()
        let slack = try XCTUnwrap(values["slack"] as? [String: String])
        addConnection("slack")
        settingsShows(signInPart("sign-in-how-0-value"), "\"display_information\"")
        XCTAssertTrue(settingsPart("sign-in-how-0-link").exists, app.debugDescription)
        try await appearances("integrations-slack", showing: signInPart("sign-in-how-0"))
        enterConnectionField("clientId", try XCTUnwrap(slack["id"]))
        XCTAssertFalse(signInButton("send").isEnabled, "Slack's app needs its secret too")
        enterConnectionField("clientSecret", try XCTUnwrap(slack["secret"]), secret: true)
        try await signsInThrough()
        try await finishSignIn("Slack")

        let address = try XCTUnwrap(values["back"] as? String)
        addConnection("x")
        settingsShows(signInPart("sign-in-how-1-value"), address)
        pressStep("how-1-copy")
        picture("integrations-x")
        // What Copy took, pasted into a field as a person would on X's page.
        let id = app.textFields["sign-in-field-clientId"]
        bringConnection(id)
        focusForPhoneTyping(id, in: app)
        tapOnPhone(id)
        let paste = app.menuItems["Paste"]
        XCTAssertTrue(paste.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(paste)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in id.value as? String == address }, object: nil, timeout: 10), .completed,
                       "Copy takes exactly the address, not \(String(describing: id.value))")
        enterConnectionField("clientId", try XCTUnwrap((values["x"] as? [String: String])?["id"]), over: true)
        try await signsInThrough()
        try await finishSignIn("X")
    }

    /// The bot's own token, so a request that went out anyway would connect it. Before Face ID is set up, as Notion's no is:
    /// the system then asks for the passcode, whose sheet has a Cancel.
    private func keepsDiscordsTokenAfterANo() async throws {
        let values = try await connectionsState()
        addConnection("discord")
        enterConnectionField("token", try XCTUnwrap(values["discord"] as? String), secret: true)
        try await sendsWithANo()
        XCTAssertFalse(signInButton("send").isEnabled, "The form keeps no token after a no")
        closeSteps()
    }

    private func connectsDiscord() async throws {
        addConnection("discord")
        enterConnectionField("token", "not-the-token", secret: true)
        pressStep("send")
        try await confirmWithFace(asked: askedCount)
        signInSays("problem", "Discord refused that token.")
        pressStep("retry")
        let values = try await connectionsState()
        enterConnectionField("token", try XCTUnwrap(values["discord"] as? String), secret: true)
        picture("integrations-discord")
        pressStep("send")
        try await confirmWithFace(asked: askedCount)
        settingsShows(signInPart("sign-in-title"), "Discord is connected on Test Mac mini.")
        pressStep("done")
        let saved = try await home("phone-files-typed")
        XCTAssertEqual(saved["files"] as? [String], [], "The phone saves nothing typed into a sign-in")
    }

    /// What Discord may do without asking, before and after a window on the computer changes it; an iPad's keyboard
    /// reaches the row and the rule by itself.
    private func rulesShown() async throws {
        let reads = app.buttons["sign-in-rule-reads"]
        if UIDevice.current.userInterfaceIdiom == .pad {
            let rows = try await connectionsState()["rows"] as? [[String: Any]] ?? []
            let id = try XCTUnwrap(rows.first { $0["name"] as? String == "Discord" }?["id"] as? String)
            XCTAssertTrue(app.buttons["connection-Discord"].waitForPresence(timeout: 20), app.debugDescription)
            pressByKeyboard(id)
            XCTAssertTrue(reads.waitForPresence(timeout: 20), app.debugDescription)
            pressByKeyboard("rule-reads")
        } else {
            openConnection("Discord")
            bringConnection(reads)
            tapOnPhone(reads, repeatDiscarded: false)
        }
        XCTAssertTrue(reads.label.contains("Asks you"), reads.label)
        let action = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "List the bot's servers")).firstMatch
        XCTAssertTrue(action.waitForPresence(timeout: 10), "The group opens its actions\n\(app.debugDescription)")
        settingsShows(signInPart("sign-in-rules-note"), "Change these in Settings → Integrations, in Infinitary on a computer.")
        bringConnection(reads)
        try await appearances("integrations-rules", showing: reads)
        closeSteps()
        _ = try await home("integrations-rule")
        openConnection("Discord")
        settingsShows(reads, "Always allowed")
        closeSteps()
    }

    private func signsInAgain() async throws {
        _ = try await home("integrations-lapse")
        let row = app.buttons["connection-Slack"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(row, "needs a sign-in again")
        picture("integrations-lapsed")
        openConnection("Slack")
        try await signsInThrough("again")
        try await finishSignIn("Slack")
        let rows = try await connectionsState()["rows"] as? [[String: Any]] ?? []
        XCTAssertEqual(rows.first { $0["name"] as? String == "Slack" }?["health"] as? String, "ok")
    }

    private func disconnectsOne() async throws {
        openConnection("X")
        pressStep("remove")
        XCTAssertTrue(signInButton("remove-yes").waitForPresence(timeout: 20), app.debugDescription)
        picture("integrations-remove")
        pressStep("cancel")
        pressStep("remove")
        pressStep("remove-yes")
        try await confirmWithFace(asked: askedCount)
        settingsShows(signInPart("sign-in-line-0"), "X keeps your app's access until you remove it in X's settings.")
        pressStep("done")
        XCTAssertTrue(app.buttons["connection-X"].waitForAbsence(timeout: 20), app.debugDescription)
        let left = try await connectionsState()
        XCTAssertEqual(connectedNames(left), ["Discord", "Slack"])
    }

    // MARK: Reading and pressing the page

    private func connectionsState() async throws -> [String: Any] { try await home("integrations-state", method: "GET") }
    private func askedCount() async throws -> Int { (try await connectionsState()["asked"] as? [String] ?? []).count }
    private func connectedNames(_ state: [String: Any]) -> [String] { (state["rows"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String } }

    private func openConnections() {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let row = app.buttons["phone-settings-integrations"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(app.buttons["phone-settings-back"].waitForPresence(timeout: 20), app.debugDescription)
    }

    private func closeConnections() {
        let close = app.buttons["close-phone-settings"]
        tapOnPhone(close, repeatDiscarded: false)
        XCTAssertTrue(close.waitForAbsence(timeout: 10), app.debugDescription)
    }

    private func addConnection(_ what: String) {
        let add = app.buttons["connection-add-\(what)"]
        XCTAssertTrue(add.waitForPresence(timeout: 20), app.debugDescription)
        bringConnection(add)
        waitUntilEnabled(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(signInPart("sign-in-title").waitForPresence(timeout: 20), app.debugDescription)
    }

    private func openConnection(_ name: String) {
        let row = app.buttons["connection-\(name)"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        bringConnection(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(signInButton("remove").waitForPresence(timeout: 20), app.debugDescription)
    }

    /// Scrolls until a person could press it: down the page first, then back up.
    private func bringConnection(_ element: XCUIElement) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp(velocity: .slow) }
        for _ in 0..<8 where !element.isHittable { app.swipeDown(velocity: .slow) }
        waitForSteadyTarget(element)
    }

    private func enterConnectionField(_ id: String, _ words: String, secret: Bool = false, over old: Bool = false) {
        let field = secret ? app.secureTextFields["sign-in-field-\(id)"] : app.textFields["sign-in-field-\(id)"]
        XCTAssertTrue(field.waitForPresence(timeout: 20), app.debugDescription)
        bringConnection(field)
        focusForPhoneTyping(field, in: app)
        // A tap leaves the caret inside words longer than the field, so what is there is chosen whole and typed over.
        if old {
            let all = app.menuItems["Select All"]
            // A tap on the caret opens the menu, and one beside it only moves the caret there.
            for _ in 0..<3 where !all.exists { tapOnPhone(field, repeatDiscarded: false); _ = all.waitForPresence(timeout: 2) }
            XCTAssertTrue(all.exists, app.debugDescription)
            tapOnPhone(all)
        }
        field.typeText(words)
        guard !secret else { return }
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in field.value as? String == words }, object: nil, timeout: 10), .completed,
                       "The field holds exactly what was typed, not \(String(describing: field.value))")
    }

    /// Sends the form, and its owner backs out of the system's question: the page says so and the computer hears nothing.
    private func sendsWithANo() async throws {
        pressStep("send")
        let cancel = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(cancel, repeatDiscarded: false)
        signInSays("problem", "Not confirmed. Nothing was changed.")
        let asked = try await connectionsState()["asked"] as? [String]
        XCTAssertEqual(asked, [], "A no sends the computer nothing")
    }

    /// Sends the form, or signs in again, with its owner's yes; the computer then opens the page whose address is asked for.
    private func signsInThrough(_ how: String = "send") async throws {
        bringConnection(signInButton(how))
        pressStep(how)
        try await confirmWithFace(asked: askedCount)
        XCTAssertTrue(app.textFields["sign-in-field-address"].waitForPresence(timeout: 30), app.debugDescription)
    }

    /// The person approves on the page: where the browser is sent back to, and the same return of another sign-in.
    private func approveConnection() async throws -> (address: String, other: String) {
        let approved = try await home("integrations-approve")
        return (try XCTUnwrap(approved["address"] as? String), try XCTUnwrap(approved["other"] as? String))
    }

    private func finishSignIn(_ name: String) async throws {
        let (address, _) = try await approveConnection()
        enterConnectionField("address", address)
        pressStep("send")
        settingsShows(signInPart("sign-in-title"), "\(name) is connected on Test Mac mini.")
        pressStep("done")
        XCTAssertTrue(app.buttons["connection-\(name)"].waitForPresence(timeout: 20), app.debugDescription)
    }
}
