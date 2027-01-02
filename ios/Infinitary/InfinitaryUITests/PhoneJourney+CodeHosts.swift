import XCTest

/// The code-hosts and code-hosts-manage parts (scripts/phone-test-plan.ts): their tests and the steps only they take.
extension PhoneJourney {
    /// INF-24984: with no computer window open, a person adds a private repository from the phone and it can be pushed to.
    /// Data: a test home signed in to no code host, whose hosts are stand-ins with a real repository over git
    /// (tests/helpers/phoneCodeHosts.ts); nobody signs in to anything real.
    /// Completion: the Add project card opens the sign-in its repository needs; a code that ran out and one GitHub
    /// refused each leave a way on; the project is then added by itself and takes a push; a repository of an organization
    /// that has not approved the app waits on, signed in to GitHub or not, says who can, and is added once one does.
    func testCodeHostsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        _ = try await home("biometry-enroll")

        try await addProject("code-hosts-private")
        settingsShows(signInPart("sign-in-title"), "Sign in to GitHub")
        settingsShows(signInPart("sign-in-line-0"), "atlas waits for this sign-in and is added by itself after it.")
        let unasked = try await codeHosts().asked
        XCTAssertEqual(unasked, [], "Opening the step asks the computer for nothing")
        try await appearances("code-hosts-needed", showing: signInPart("sign-in-title"))
        pressStep("go")
        try await confirmHost(first: true)
        settingsShows(signInPart("sign-in-code"), "WDJB-MJHT")
        signInSays("waiting", "Waiting for github.com")
        signInSays("foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        picture("code-hosts-code")
        _ = try await home("code-hosts-expire")
        signInSays("problem", "The code expired.")
        XCTAssertEqual(signInButton("retry").label, "Get a new code")
        picture("code-hosts-code-expired")

        pressStep("retry")
        try await confirmHost()
        settingsShows(signInPart("sign-in-code"), "WDJB-MJHT")
        _ = try await home("code-hosts-refuse")
        XCTAssertTrue(signInPart("sign-in-problem").waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(signInPart("sign-in-code").exists, "A refused code is gone")
        picture("code-hosts-refused")

        pressStep("retry")
        try await approveCode(signedInTo: "GitHub")
        try await added("atlas")
        let pushed = try await home("code-hosts-push")
        XCTAssertEqual(pushed["pushed"] as? String, "From the phone", "The private project takes a push")

        _ = try await home("code-hosts-sign-out")
        try await addProject("code-hosts-limited")
        settingsShows(signInPart("sign-in-title"), "Sign in to GitHub")
        pressStep("go")
        try await confirmHost()
        settingsShows(signInPart("sign-in-code"), "WDJB-MJHT")
        _ = try await home("code-hosts-approve")
        settingsShows(signInPart("sign-in-title"), "acme has not approved Infinitary on GitHub")
        pressStep("close")
        XCTAssertTrue(signInPart("sign-in-title").waitForAbsence(timeout: 10), app.debugDescription)

        try await addProject("code-hosts-limited-too")
        settingsShows(signInPart("sign-in-title"), "acme has not approved Infinitary on GitHub")
        settingsShows(signInPart("sign-in-line-0"), "One of its owners can approve Infinitary on GitHub.")
        XCTAssertTrue(signInButton("open-organization").exists, app.debugDescription)
        signInSays("foot", "the last way is GitHub CLI’s sign-in, which needs a terminal on Test Mac mini.")
        try await appearances("code-hosts-organization", showing: signInPart("sign-in-title"))
        _ = try await home("code-hosts-organization-approves")
        pressStep("again")
        try await approveCode(signedInTo: "GitHub")
        try await added("tide-tables")
        try await added("harbor-lights")
        let asked = try await codeHosts().asked
        XCTAssertEqual(asked, Array(repeating: "inf:forges:sign-in", count: 5), "Each sign-in had its own yes")
        try await signsInThroughARevision()
    }

    /// A choice that signs in to a code host opens no steps while a revision waits for the typing to stop.
    /// Data: the cards-revise part's decision with a text box, whose choice signs in to GitHub; the steps are opened and
    /// never followed, so nothing is signed in to.
    /// Completion: the press shows the revised body and no steps; pressed again, it opens them.
    private func signsInThroughARevision() async throws {
        let card = try await home("typed-card-sign-in")
        let title = try XCTUnwrap(card["title"] as? String), field = try XCTUnwrap(card["field"] as? String)
        let first = app.webViews.staticTexts[try XCTUnwrap(card["first"] as? String)]
        let signIn = app.buttons[try XCTUnwrap(card["choice"] as? String)].firstMatch
        XCTAssertTrue(signIn.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(first.waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        let note = app.webViews.textViews[field].firstMatch
        XCTAssertTrue(note.waitForPresence(timeout: 10), app.debugDescription)
        reveal(note); focusForPhoneTyping(note, in: app)
        app.typeText("lamp")
        let revision = try await home("typed-card-revise")
        let revised = app.webViews.staticTexts[try XCTUnwrap(revision["revised"] as? String)]
        let updated = app.buttons["card-update-waits"]
        XCTAssertTrue(updated.waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(signIn)
        let steps = signInPart("sign-in-title")
        XCTAssertFalse(steps.waitForPresence(timeout: 3), "A sign-in pressed on a version that had changed opened its steps\n\(app.debugDescription)")
        XCTAssertTrue(revised.waitForPresence(timeout: 10), "The refused sign-in did not show the revision\n\(app.debugDescription)")
        picture("code-hosts-revision-after-the-press")
        reveal(signIn); tapOnPhone(signIn)
        XCTAssertTrue(steps.waitForPresence(timeout: 20), "The sign-in pressed on the revision never opened its steps\n\(app.debugDescription)")
    }

    /// INF-24984: the same person signs in to and out of each kind of host from Settings, Projects, and again from the
    /// card about a lapsed sign-in. Data: the same test home, signed in nowhere.
    /// Completion: a GitHub Enterprise key is refused, then kept; Bitbucket's token, GitLab's key and GitLab's code with
    /// the person's own application each sign in; signing out takes the computer's own sign-in away; the phone saves no
    /// key.
    func testManageCodeHostsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        _ = try await home("biometry-enroll")
        openProjects()
        settingsShows(settingsPart("code-host-empty-home"), "Test Mac mini needs a sign-in before it can add and push to private projects.")
        try await appearances("code-hosts-settings-empty", showing: settingsPart("code-host-empty-home"))
        try await signInWithKeys()
        try await signInToGitLab()
        try await lapsedHost()
    }

    /// GitHub Enterprise by address and key, which it refuses and then takes; then Bitbucket's token.
    private func signInWithKeys() async throws {
        if UIDevice.current.userInterfaceIdiom == .pad {
            arrowTo(NSPredicate(format: "identifier == 'phone-settings-ring-code-host-add-home'"), "Sign in to a code host")
            app.typeKey("\n", modifierFlags: [])
            XCTAssertTrue(hostChoice("server:github").waitForPresence(timeout: 20), app.debugDescription)
            pressByKeyboard("server:github")
        } else {
            addHost("server:github")
        }
        let address = app.textFields["sign-in-field"]
        XCTAssertTrue(address.waitForPresence(timeout: 20), app.debugDescription)
        enterStep("https://github.example.com/team/app", secret: false)
        settingsShows(signInPart("sign-in-title"), "Sign in to github.example.com")
        let key = app.secureTextFields["sign-in-field"]
        XCTAssertTrue(key.waitForPresence(timeout: 20), app.debugDescription)
        try await appearances("code-hosts-key", showing: signInPart("sign-in-title"))
        _ = try await home("code-hosts-reject-keys")
        enterStep("invented-phone-host-key", secret: true)
        try await confirmHost(first: true)
        signInSays("problem", "github.example.com did not accept that key. Make a new one and try again.")
        var held = try await codeHosts().signIns
        XCTAssertEqual(held, [:], "A refused key signs in to nothing")
        picture("code-hosts-key-refused")
        _ = try await home("code-hosts-take-keys")
        enterStep("invented-phone-host-key", secret: true)
        try await confirmHost()
        connectedTo("github.example.com")
        let saved = try await home("phone-files-typed")
        XCTAssertEqual(saved["files"] as? [String], [], "The phone saves nothing typed into a sign-in")

        addHost("server:bitbucket")
        XCTAssertTrue(app.textFields["sign-in-field"].waitForPresence(timeout: 20), app.debugDescription)
        pressStep("send")
        XCTAssertTrue(app.secureTextFields["sign-in-field"].waitForPresence(timeout: 20), app.debugDescription)
        picture("code-hosts-bitbucket")
        enterStep("ATATT3xFfGF0hermetic_sign-in-key=0A1B2C3D", secret: true)
        try await confirmHost()
        connectedTo("Bitbucket")
        held = try await codeHosts().signIns
        XCTAssertEqual(held, ["github.example.com": "ok", "bitbucket.org": "ok"])
    }

    /// GitLab with a key, signed out of, then with a code and the person's own application ID.
    private func signInToGitLab() async throws {
        addHost("server:gitlab")
        pressStep("send")
        XCTAssertTrue(hostChoice("use-key").waitForPresence(timeout: 20), app.debugDescription)
        picture("code-hosts-gitlab-ways")
        tapOnPhone(hostChoice("use-key"), repeatDiscarded: false)
        XCTAssertTrue(app.secureTextFields["sign-in-field"].waitForPresence(timeout: 20), app.debugDescription)
        enterStep("glpat-hermetic-sign-in-key", secret: true)
        try await confirmHost()
        connectedTo("GitLab")

        let row = app.buttons["code-host-home-gitlab.com"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        try await appearances("code-hosts-settings", showing: row)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        settingsShows(signInPart("sign-in-line-0"), "Signed in as")
        picture("code-hosts-manage")
        pressStep("out")
        XCTAssertTrue(signInButton("out-yes").waitForPresence(timeout: 20), app.debugDescription)
        picture("code-hosts-sign-out")
        pressStep("out-yes")
        try await confirmHost()
        XCTAssertTrue(signInPart("sign-in-title").waitForAbsence(timeout: 20), app.debugDescription)
        XCTAssertTrue(row.waitForAbsence(timeout: 20), app.debugDescription)
        let held = try await codeHosts().signIns
        XCTAssertNil(held["gitlab.com"], "Signed out on the computer")

        addHost("server:gitlab")
        pressStep("send")
        XCTAssertTrue(hostChoice("use-code").waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(hostChoice("use-code"), repeatDiscarded: false)
        XCTAssertTrue(signInPart("sign-in-field").waitForPresence(timeout: 20), app.debugDescription)
        try await appearances("code-hosts-gitlab-application", showing: signInPart("sign-in-title"))
        enterStep(String(repeating: "a1b2c3d4", count: 8), secret: false)
        try await confirmHost()
        settingsShows(signInPart("sign-in-code"), "WDJBMJHT")
        _ = try await home("code-hosts-approve")
        connectedTo("GitLab")
    }

    /// GitHub signed in to from Settings stops being taken: the first mate's own card opens that host's sign-in.
    private func lapsedHost() async throws {
        addHost("host:github")
        try await approveCode(signedInTo: "GitHub")
        tapOnPhone(app.buttons["close-phone-settings"], repeatDiscarded: false)
        XCTAssertTrue(app.buttons["close-phone-settings"].waitForAbsence(timeout: 10), app.debugDescription)
        _ = try await home("code-hosts-lapse")
        let signIn = app.buttons["card-action-sign-in"]
        waitForShownBodyRevealed()
        reveal(signIn)
        waitUntilEnabled(signIn)
        picture("code-hosts-lapsed-card")
        tapOnPhone(signIn, repeatDiscarded: false)
        try await approveCode(signedInTo: "GitHub")
        let held = try await readPhoneUntil(20, read: { try await codeHosts().signIns["github.com"] }, until: { $0 == "ok" })
        XCTAssertEqual(held, "ok")
        XCTAssertTrue(signIn.waitForAbsence(timeout: 20), "The card goes once the sign-in works\n\(app.debugDescription)")
    }

    // MARK: Steps both take

    /// Puts up a card to add a repository and presses Add on it.
    private func addProject(_ command: String) async throws {
        _ = try await home(command)
        let add = app.buttons["card-action-add"]
        waitForShownBodyRevealed()
        reveal(add)
        waitUntilEnabled(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(signInPart("sign-in-title").waitForPresence(timeout: 30), app.debugDescription)
    }

    private func added(_ project: String) async throws {
        let projects = try await readPhoneUntil(30, read: { try await codeHosts().projects }, until: { $0.contains(project) })
        XCTAssertTrue(projects.contains(project), "\(project) was never added by itself: \(projects)")
    }

    /// The owner's yes, GitHub's code, and the person's approval on GitHub's page.
    private func approveCode(signedInTo name: String) async throws {
        try await confirmHost()
        settingsShows(signInPart("sign-in-code"), "WDJB-MJHT")
        _ = try await home("code-hosts-approve")
        connectedTo(name)
    }

    private func connectedTo(_ name: String) {
        settingsShows(signInPart("sign-in-title"), "Test Mac mini is signed in to \(name)")
        picture("code-hosts-signed-in")
        pressStep("done")
        XCTAssertTrue(signInPart("sign-in-title").waitForAbsence(timeout: 10), app.debugDescription)
    }

    private func confirmHost(first: Bool = false) async throws {
        try await confirmWithFace(first: first, record: "code-hosts-state")
    }

    private func hostChoice(_ id: String) -> XCUIElement { app.buttons["sign-in-choice-\(id)"].firstMatch }

    private func openProjects() {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let row = app.buttons["phone-settings-projects"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(row.waitForAbsence(timeout: 20), app.debugDescription)
    }

    private func addHost(_ choice: String) {
        let add = app.buttons["code-host-add-home"]
        XCTAssertTrue(add.waitForPresence(timeout: 20), app.debugDescription)
        for _ in 0..<4 where !add.isHittable { app.swipeUp(velocity: .slow) }
        waitForSteadyTarget(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(hostChoice(choice).waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(hostChoice(choice))
        tapOnPhone(hostChoice(choice), repeatDiscarded: false)
    }

    private func codeHosts() async throws -> (asked: [String], signIns: [String: String], projects: [String]) {
        let state = try await home("code-hosts-state", method: "GET")
        let held = state["signIns"] as? [[String: Any]] ?? []
        let signIns = held.map { ($0["host"] as? String ?? "", $0["state"] as? String ?? "") }
        return (state["asked"] as? [String] ?? [], Dictionary(signIns, uniquingKeysWith: { first, _ in first }), state["projects"] as? [String] ?? [])
    }
}
